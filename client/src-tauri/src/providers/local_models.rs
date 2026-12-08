//! Small, pinned catalog. Only explicit downloads use the network.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Manager;

struct Model {
    id: &'static str,
    name: &'static str,
    filename: &'static str,
    url: &'static str,
    size: u64,
    sha: &'static str,
}

const MODELS: &[Model] = &[
    Model {
        id: "gigaam-v4", name: "GigaAM-v4 RNN-T Q8_0",
        filename: "gigaam-v4-e2e-rnnt-Q8_0.gguf",
        url: "https://huggingface.co/handy-computer/gigaam-v4-e2e-rnnt-gguf/resolve/442d9ac7b0e71f6db48ad8021600a51bf48509c8/gigaam-v4-e2e-rnnt-Q8_0.gguf",
        size: 255076352, sha: "debd6179b9948beba5c60c0944285e577f732610dd50dee1233884e4b46e3e29",
    },
    Model {
        id: "parakeet-ultra", name: "Parakeet Ultra Q8_0",
        filename: "parakeet-ultra-Q8_0.gguf",
        url: "https://huggingface.co/handy-computer/parakeet-ultra-gguf/resolve/a1539be1b849ea7463b88343e5277b373d0c4ea9/parakeet-ultra-Q8_0.gguf",
        size: 740363168, sha: "007a59761e9258779f189df396b50d12b83bb5b79e66df4b955c230d2f2a0a59",
    },
];

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub id: String,
    #[serde(default)]
    pub custom_path: String,
}

fn entry(id: &str) -> Result<&'static Model, String> {
    MODELS
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| "Unknown local model".into())
}

fn directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|p| p.join("local-asr-models"))
        .map_err(|_| "Could not locate local model directory".into())
}

fn hash_matches(path: &Path, size: u64, sha: &str) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    if file.metadata().map(|m| m.len()).ok() != Some(size) {
        return false;
    }
    let mut hash = Sha256::new();
    let mut buf = vec![0; 1024 * 1024];
    loop {
        match file.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => hash.update(&buf[..n]),
            Err(_) => return false,
        }
    }
    format!("{:x}", hash.finalize()) == sha
}

pub fn resolve(app: &tauri::AppHandle, selection: &Selection) -> Result<PathBuf, String> {
    if selection.id == "custom" {
        let path = PathBuf::from(&selection.custom_path);
        if !path.is_absolute()
            || !path.is_file()
            || !path
                .extension()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.eq_ignore_ascii_case("gguf"))
        {
            return Err("Select an existing GGUF model file".into());
        }
        Ok(path)
    } else {
        Ok(directory(app)?.join(entry(&selection.id)?.filename))
    }
}

pub fn verify(path: &Path, selection: &Selection) -> Result<(), String> {
    if selection.id == "custom" {
        return Ok(());
    }
    let model = entry(&selection.id)?;
    if !hash_matches(path, model.size, model.sha) {
        return Err("Local model is missing or failed SHA-256 verification. Download it in Voice Engine settings.".into());
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    id: &'static str,
    name: &'static str,
    size: u64,
    downloaded: bool,
}

#[tauri::command]
pub fn local_model_catalog(app: tauri::AppHandle) -> Result<Vec<ModelInfo>, String> {
    let dir = directory(&app)?;
    Ok(MODELS
        .iter()
        .map(|model| ModelInfo {
            id: model.id,
            name: model.name,
            size: model.size,
            downloaded: fs::metadata(dir.join(model.filename))
                .is_ok_and(|m| m.is_file() && m.len() == model.size),
        })
        .collect())
}

#[tauri::command]
pub fn local_custom_model_size(path: String) -> Result<u64, String> {
    let p = PathBuf::from(path);
    if !p.is_absolute()
        || !p
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("gguf"))
    {
        return Err("Select an existing GGUF model file".into());
    }
    fs::metadata(p)
        .ok()
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .ok_or_else(|| "Could not read GGUF file".into())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    id: String,
    bytes: u64,
    total: u64,
}

struct Download {
    progress: Progress,
    cancelled: Arc<AtomicBool>,
}

static DOWNLOAD: Mutex<Option<Download>> = Mutex::new(None);

#[tauri::command]
pub fn local_model_download_progress() -> Option<Progress> {
    DOWNLOAD.lock().ok()?.as_ref().map(|d| d.progress.clone())
}

#[tauri::command]
pub fn local_model_cancel_download(id: String) {
    if let Ok(guard) = DOWNLOAD.lock() {
        if let Some(download) = guard.as_ref().filter(|d| d.progress.id == id) {
            download.cancelled.store(true, Ordering::Release);
        }
    }
}

// Release the single-download slot even on cancellation or errors.
struct DownloadGuard;
impl Drop for DownloadGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = DOWNLOAD.lock() {
            *guard = None;
        }
    }
}

struct PartialFile(PathBuf);
impl Drop for PartialFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

// Preserve the same request future across short cancellation checks, including
// while waiting for HTTP headers or a stalled response body.
async fn cancellable<T>(
    cancelled: &AtomicBool,
    future: impl std::future::Future<Output = T>,
) -> Result<T, String> {
    let mut future = std::pin::pin!(future);
    loop {
        if cancelled.load(Ordering::Acquire) {
            return Err("Download cancelled".into());
        }
        if let Ok(value) =
            tokio::time::timeout(std::time::Duration::from_millis(100), future.as_mut()).await
        {
            return Ok(value);
        }
    }
}

#[tauri::command]
pub async fn local_model_download(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let model = entry(&id)?;
    download_model(directory(&app)?, model).await
}

async fn download_model(dir: PathBuf, model: &Model) -> Result<(), String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut slot = DOWNLOAD.lock().map_err(|_| "Download state unavailable")?;
        if slot.is_some() {
            return Err("A model download is already running".into());
        }
        *slot = Some(Download {
            progress: Progress {
                id: model.id.to_owned(),
                bytes: 0,
                total: model.size,
            },
            cancelled: cancelled.clone(),
        });
    }
    let _guard = DownloadGuard;
    fs::create_dir_all(&dir).map_err(|_| "Could not create local model directory")?;
    let final_path = dir.join(model.filename);
    // Reuse a verified file even if the current session has it memory-mapped.
    if hash_matches(&final_path, model.size, model.sha) {
        return Ok(());
    }
    let partial =
        PartialFile(dir.join(format!("{}.{}.part", model.filename, uuid::Uuid::new_v4())));
    let mut file = File::options()
        .create_new(true)
        .write(true)
        .open(&partial.0)
        .map_err(|_| "Could not create temporary model file")?;
    // A short read timeout bounds cancellation even when the server stalls.
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .read_timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|_| "Could not initialize download")?;
    let mut response = cancellable(&cancelled, client.get(model.url).send())
        .await?
        .map_err(|_| "Model download connection failed")?
        .error_for_status()
        .map_err(|_| "Model download server returned an error")?;
    let mut bytes = 0u64;
    let mut hash = Sha256::new();
    loop {
        if cancelled.load(Ordering::Acquire) {
            return Err("Download cancelled".into());
        }
        let Some(chunk) = cancellable(&cancelled, response.chunk())
            .await?
            .map_err(|_| "Model download interrupted")?
        else {
            break;
        };
        bytes += chunk.len() as u64;
        if bytes > model.size {
            return Err("Model download exceeds expected size".into());
        }
        file.write_all(&chunk)
            .map_err(|_| "Could not write model file")?;
        hash.update(&chunk);
        if let Ok(mut slot) = DOWNLOAD.lock() {
            if let Some(download) = slot.as_mut() {
                download.progress.bytes = bytes;
            }
        }
    }
    if bytes != model.size || format!("{:x}", hash.finalize()) != model.sha {
        return Err("Model SHA-256 or size verification failed".into());
    }
    file.sync_all().map_err(|_| "Could not flush model file")?;
    drop(file);
    if cancelled.load(Ordering::Acquire) {
        return Err("Download cancelled".into());
    }
    // Never delete the previous verified file first. On Windows a mapped model
    // may prevent replacement; leave the previous file intact in that case.
    fs::rename(&partial.0, final_path)
        .map_err(|_| "Could not replace model file; switch away from the loaded model and retry")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verifies_size_and_content() {
        let path = std::env::temp_dir().join(format!("sayforge-model-{}", uuid::Uuid::new_v4()));
        let _cleanup = PartialFile(path.clone());
        fs::write(&path, b"abc").unwrap();
        let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(hash_matches(&path, 3, sha));
        assert!(!hash_matches(&path, 4, sha));
        fs::write(&path, b"abd").unwrap();
        assert!(!hash_matches(&path, 3, sha));
    }
    #[test]
    fn download_checks_content_and_cancels_stalled_response() {
        use std::{
            net::TcpListener,
            thread,
            time::{Duration, Instant},
        };
        let dir = std::env::temp_dir().join(format!("sayforge-download-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(dir.clone());
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        for (body, cancel, expected) in [
            ("abd", false, false),
            ("abc", false, true),
            ("a", true, false),
        ] {
            let filename = "test.gguf";
            // Ensure a failed transfer never replaces a previously existing file.
            fs::write(dir.join(filename), b"old").unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/model", listener.local_addr().unwrap());
            let model = Model {
                id: "test",
                name: "Test",
                filename,
                url: Box::leak(url.into_boxed_str()),
                size: 3,
                sha: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            };
            let server = thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut buf = [0; 4096];
                let _ = socket.read(&mut buf).unwrap();
                write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\n{body}"
                )
                .unwrap();
                if cancel {
                    let deadline = Instant::now() + Duration::from_secs(3);
                    while local_model_download_progress().is_some_and(|p| p.bytes == 0)
                        && Instant::now() < deadline
                    {
                        thread::sleep(Duration::from_millis(10));
                    }
                    assert_eq!(local_model_download_progress().unwrap().bytes, 1);
                    local_model_cancel_download("test".into());
                    // The client must return without waiting for EOF.
                    thread::sleep(Duration::from_secs(1));
                }
            });
            let start = Instant::now();
            let result = rt.block_on(download_model(dir.clone(), &model));
            if cancel {
                assert_eq!(result.as_ref().unwrap_err(), "Download cancelled");
                assert!(start.elapsed() < Duration::from_secs(1));
            }
            server.join().unwrap();
            assert_eq!(result.is_ok(), expected);
            assert_eq!(
                fs::read(dir.join(filename)).unwrap(),
                if expected { b"abc" } else { b"old" }
            );
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
            assert!(local_model_download_progress().is_none());
        }
    }

    #[test]
    fn catalog_rejects_arbitrary_downloads() {
        assert!(entry("gigaam-v4").is_ok());
        assert!(entry("parakeet-ultra").is_ok());
        assert!(entry("../untrusted").is_err());
    }
}
