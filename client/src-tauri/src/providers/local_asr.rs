//! Offline C ABI adapter for the pinned transcribe.cpp 0.6.0 distribution.
//! Model/session/run params use upstream NULL defaults. Backend selection uses
//! the versioned C struct, with size and alignment checked before initialization.
use super::{
    local_models::{self, Selection},
    types::AsrResult,
};
use base64::Engine as _;
use libloading::os::windows::{
    Library, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
};
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::Mutex;
use std::time::Instant;
use tauri::Manager;

type Handle = *mut c_void;
type Load = unsafe extern "C" fn(*const c_char, *const c_void, *mut Handle) -> c_int;
type Session = unsafe extern "C" fn(Handle, *const c_void, *mut Handle) -> c_int;
type Free = unsafe extern "C" fn(Handle);
type Run = unsafe extern "C" fn(Handle, *const f32, c_int, *const c_void) -> c_int;
type Text = unsafe extern "C" fn(Handle) -> *const c_char;
type Version = unsafe extern "C" fn() -> *const c_char;

// transcribe_backend_init_params from include/transcribe.h at v0.6.0.
#[repr(C)]
struct BackendInitParams {
    struct_size: u64,
    artifact_dir: *const c_char,
    allowed_backends: u32,
}
const ABI_BACKEND_INIT_PARAMS: c_int = 15;
const BACKEND_MASK_CPU: u32 = 1;
type SetLog =
    unsafe extern "C" fn(unsafe extern "C" fn(c_int, *const c_char, *mut c_void), *mut c_void);

// The upstream logger can include model paths and recognized content.
unsafe extern "C" fn discard_log(_: c_int, _: *const c_char, _: *mut c_void) {}

struct Api {
    _library: Library,
    load: Load,
    session: Session,
    model_free: Free,
    session_free: Free,
    run: Run,
    text: Text,
}

impl Api {
    fn open(path: &Path) -> Result<Self, String> {
        // Use the absolute package path and exclude CWD/PATH from DLL dependency search.
        let library = unsafe {
            Library::load_with_flags(
                path,
                LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
            )
        }
        .map_err(|_| "Could not load the bundled local ASR engine")?;
        unsafe {
            fn symbol<T: Copy>(lib: &Library, name: &[u8]) -> Result<T, String> {
                unsafe { lib.get::<T>(name).map(|s| *s) }
                    .map_err(|_| "Local ASR ABI mismatch".into())
            }
            let version: Version = symbol(&library, b"transcribe_version\0")?;
            let v = version();
            if v.is_null() || CStr::from_ptr(v).to_bytes() != b"0.6.0" {
                return Err("Unexpected local ASR engine version".into());
            }
            let set_log: SetLog = symbol(&library, b"transcribe_log_set\0")?;
            let api = Self {
                load: symbol(&library, b"transcribe_model_load_file\0")?,
                session: symbol(&library, b"transcribe_session_init\0")?,
                model_free: symbol(&library, b"transcribe_model_free\0")?,
                session_free: symbol(&library, b"transcribe_session_free\0")?,
                run: symbol(&library, b"transcribe_run\0")?,
                text: symbol(&library, b"transcribe_full_text\0")?,
                _library: library,
            };
            // Register CPU plugins before loading any models. Vulkan on the
            // tested Radeon 780M terminates the process in GigaAM-v4 inference.
            // CPU is the stable lane for this pinned release.
            let size: unsafe extern "C" fn(c_int) -> usize =
                symbol(&api._library, b"transcribe_abi_struct_size\0")?;
            let align: unsafe extern "C" fn(c_int) -> usize =
                symbol(&api._library, b"transcribe_abi_struct_align\0")?;
            if size(ABI_BACKEND_INIT_PARAMS) != std::mem::size_of::<BackendInitParams>()
                || align(ABI_BACKEND_INIT_PARAMS) != std::mem::align_of::<BackendInitParams>()
            {
                return Err("Local ASR backend ABI mismatch".into());
            }
            let params_init: unsafe extern "C" fn(*mut BackendInitParams) =
                symbol(&api._library, b"transcribe_backend_init_params_init\0")?;
            let init: unsafe extern "C" fn(*const BackendInitParams) -> c_int =
                symbol(&api._library, b"transcribe_init_backends_ex\0")?;
            let mut params = std::mem::MaybeUninit::<BackendInitParams>::uninit();
            params_init(params.as_mut_ptr());
            let mut params = params.assume_init();
            params.allowed_backends = BACKEND_MASK_CPU;
            set_log(discard_log, null_mut());
            let code = init(&params);
            if code != 0 {
                return Err(format!(
                    "Local ASR CPU initialization failed (status {code})"
                ));
            }
            Ok(api)
        }
    }
}

struct Loaded {
    path: PathBuf,
    selection_id: String,
    model: Handle,
    session: Handle,
}

// The C API explicitly permits transferring a session between threads, but not
// concurrent access. ENGINE is the sole owner and serializes every use/free.
unsafe impl Send for Loaded {}

struct Engine {
    api: Api,
    loaded: Option<Loaded>,
}

impl Engine {
    fn clear(&mut self) {
        if let Some(model) = self.loaded.take() {
            unsafe {
                (self.api.session_free)(model.session);
                (self.api.model_free)(model.model);
            }
        }
    }

    fn prepare(&mut self, path: PathBuf, selection: &Selection) -> Result<(), String> {
        if self
            .loaded
            .as_ref()
            .is_some_and(|m| m.path == path && m.selection_id == selection.id)
        {
            return Ok(());
        }
        local_models::verify(&path, selection)?;
        let utf8 = path.to_str().ok_or("Model path is not valid UTF-8")?;
        let filename = CString::new(utf8).map_err(|_| "Invalid model path")?;
        // Release the previous model before allocating the next one.
        self.clear();
        let mut model = null_mut();
        let mut session = null_mut();
        unsafe {
            let code = (self.api.load)(filename.as_ptr(), null(), &mut model);
            if code != 0 || model.is_null() {
                if !model.is_null() {
                    (self.api.model_free)(model);
                }
                return Err(format!("Local ASR model load failed (status {code})"));
            }
            let code = (self.api.session)(model, null(), &mut session);
            if code != 0 || session.is_null() {
                if !session.is_null() {
                    (self.api.session_free)(session);
                }
                (self.api.model_free)(model);
                return Err(format!(
                    "Local ASR session initialization failed (status {code})"
                ));
            }
        }
        self.loaded = Some(Loaded {
            path,
            selection_id: selection.id.clone(),
            model,
            session,
        });
        Ok(())
    }

    fn recognize(&mut self, samples: &[f32]) -> Result<AsrResult, String> {
        let loaded = self.loaded.as_ref().ok_or("Local model is not loaded")?;
        let count = c_int::try_from(samples.len()).map_err(|_| "Audio is too long")?;
        let start = Instant::now();
        unsafe {
            let code = (self.api.run)(loaded.session, samples.as_ptr(), count, null());
            // Nonzero statuses include truncated and aborted results. Never insert partial text.
            if code != 0 {
                return Err(format!("Local ASR failed (status {code})"));
            }
            let text = (self.api.text)(loaded.session);
            if text.is_null() {
                return Err("Local ASR returned no result".into());
            }
            let text = CStr::from_ptr(text)
                .to_str()
                .map_err(|_| "Local ASR returned invalid UTF-8")?
                .to_owned();
            Ok(AsrResult {
                text,
                elapsed_ms: start.elapsed().as_millis() as u64,
            })
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.clear();
    }
}

// Keep the DLL loaded for the entire process (including ggml's global backend
// registry); release only the cached model when switching models.
static ENGINE: Mutex<Option<Engine>> = Mutex::new(None);

fn library_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let path = app
        .path()
        .resource_dir()
        .map_err(|_| "Could not locate local ASR engine")?
        .join("transcribe-libs")
        .join("transcribe.dll");
    #[cfg(debug_assertions)]
    if !path.is_file() {
        return Ok(Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("transcribe-libs")
            .join("transcribe.dll"));
    }
    Ok(path)
}

fn with_model<T>(
    app: &tauri::AppHandle,
    selection: &Selection,
    action: impl FnOnce(&mut Engine) -> Result<T, String>,
) -> Result<T, String> {
    let path = local_models::resolve(app, selection)?;
    let mut slot = ENGINE.lock().map_err(|_| "Local ASR engine unavailable")?;
    if slot.is_none() {
        *slot = Some(Engine {
            api: Api::open(&library_path(app)?)?,
            loaded: None,
        });
    }
    let engine = slot.as_mut().unwrap();
    engine.prepare(path, selection)?;
    action(engine)
}

fn decode_pcm(audio_b64: &str) -> Result<Vec<f32>, String> {
    // Recorder limit is five minutes of mono 16 kHz PCM16.
    if audio_b64.len() > 12_800_000 {
        return Err("Audio is too long".into());
    }
    let pcm = base64::engine::general_purpose::STANDARD
        .decode(audio_b64)
        .map_err(|_| "Invalid local ASR audio")?;
    if pcm.is_empty() || pcm.len() % 2 != 0 || pcm.len() > 9_600_000 {
        return Err("Expected nonempty 16 kHz mono PCM16 audio".into());
    }
    Ok(pcm
        .chunks_exact(2)
        .map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0)
        .collect())
}

#[tauri::command]
pub async fn local_asr_preload(app: tauri::AppHandle, selection: Selection) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || with_model(&app, &selection, |_| Ok(())))
        .await
        .map_err(|_| "Local model initialization failed")?
}

#[tauri::command]
pub async fn local_asr_transcribe(
    app: tauri::AppHandle,
    selection: Selection,
    audio_b64: String,
) -> Result<AsrResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let samples = decode_pcm(&audio_b64)?;
        with_model(&app, &selection, |engine| engine.recognize(&samples))
    })
    .await
    .map_err(|_| "Local ASR worker failed")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pcm_validation() {
        assert!(decode_pcm("").is_err());
        assert!(decode_pcm("!").is_err());
        assert!(decode_pcm("AQ==").is_err());
        assert_eq!(
            decode_pcm("AIAAAP9/").unwrap(),
            vec![-1.0, 0.0, 32767.0 / 32768.0]
        );
    }

    #[test]
    fn bundled_native_abi_loads() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("transcribe-libs")
            .join("transcribe.dll");
        let mut slot = ENGINE.lock().unwrap();
        if slot.is_none() {
            *slot = Some(Engine {
                api: Api::open(&path).expect("prepared native ASR library"),
                loaded: None,
            });
        }
    }

    #[test]
    #[ignore = "requires verified GigaAM GGUF and 30s PCM fixture supplied explicitly"]
    fn real_model_smoke() {
        let path = PathBuf::from(std::env::var_os("SAYFORGE_ASR_SMOKE_MODEL").expect("model path"));
        let pcm =
            std::fs::read(std::env::var_os("SAYFORGE_ASR_SMOKE_PCM").expect("PCM path")).unwrap();
        assert_eq!(pcm.len(), 30 * 16000 * 2);
        let samples = decode_pcm(&base64::engine::general_purpose::STANDARD.encode(pcm)).unwrap();
        let selection = Selection {
            id: "gigaam-v4".into(),
            custom_path: String::new(),
        };
        bundled_native_abi_loads();
        let mut slot = ENGINE.lock().unwrap();
        let engine = slot.as_mut().unwrap();
        engine.prepare(path.clone(), &selection).unwrap();
        let session = engine.loaded.as_ref().unwrap().session;
        for i in 0..3 {
            engine.prepare(path.clone(), &selection).unwrap();
            assert_eq!(engine.loaded.as_ref().unwrap().session, session);
            let result = engine.recognize(&samples).unwrap();
            assert!(!result.text.trim().is_empty());
            println!(
                "30s ASR pass {}: {} ms; {} characters",
                i + 1,
                result.elapsed_ms,
                result.text.chars().count()
            );
        }
    }
}
