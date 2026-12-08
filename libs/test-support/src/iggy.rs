//! Shared Apache Iggy fixture for integration tests.

use std::net::TcpListener;
use std::sync::OnceLock;
use std::time::Duration;
use testcontainers::{
    ContainerAsync, GenericImage, ImageExt,
    core::{IntoContainerPort, WaitFor},
    runners::AsyncRunner,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::OnceCell;

/// Environment variable naming an external Iggy TCP connection string (`iggy://...`).
pub const EXTERNAL_URL_ENV: &str = "OBSERVABLE_TEST_IGGY_URL";
pub const IMAGE_NAME: &str = "apache/iggy";
pub const IMAGE_TAG: &str = "0.10.0";

const SECCOMP_PROFILE_JSON: &str = include_str!("../../../deploy/iggy/iggy-seccomp.json");

static CONTAINER: OnceCell<ContainerAsync<GenericImage>> = OnceCell::const_new();
static SHARED_URL: OnceCell<String> = OnceCell::const_new();
static CONTAINER_ID: OnceLock<String> = OnceLock::new();

#[dtor::dtor(unsafe)]
fn cleanup_on_exit() {
    if let Some(id) = CONTAINER_ID.get() {
        let _ = std::process::Command::new("docker")
            .args(["rm", "-f", "-v", id])
            .output();
    }
}

fn compact_seccomp_profile() -> String {
    SECCOMP_PROFILE_JSON
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n'))
        .collect()
}

fn pick_free_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
    listener.local_addr().expect("ephemeral local_addr").port()
}

async fn wait_for_http_ping(http_port: u16) {
    let addr = format!("127.0.0.1:{http_port}");
    for _ in 0..100 {
        if let Ok(mut stream) = tokio::net::TcpStream::connect(&addr).await {
            let req = b"GET /ping HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
            if stream.write_all(req).await.is_ok() {
                let mut buf = [0_u8; 64];
                if let Ok(n) = stream.read(&mut buf).await
                    && std::str::from_utf8(&buf[..n]).is_ok_and(|s| s.contains("200 OK"))
                {
                    return;
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    panic!("Iggy HTTP /ping on {addr} did not become ready within 15s");
}

async fn start_iggy_container() -> (ContainerAsync<GenericImage>, u16, u16) {
    let tcp_port = pick_free_port();
    let http_port = pick_free_port();
    let seccomp = format!("seccomp={}", compact_seccomp_profile());

    let container = GenericImage::new(IMAGE_NAME, IMAGE_TAG)
        .with_wait_for(WaitFor::message_on_stdout("server HTTP listener started"))
        .with_env_var("IGGY_ROOT_USERNAME", "iggy")
        .with_env_var("IGGY_ROOT_PASSWORD", "iggy")
        .with_env_var("IGGY_TCP_ADDRESS", "0.0.0.0:8090")
        .with_env_var("IGGY_HTTP_ADDRESS", "0.0.0.0:3000")
        .with_env_var("IGGY_NODE_ADVERTISED_ADDRESS", "localhost")
        .with_env_var("IGGY_SHARDING_CPU_ALLOCATION", "1")
        .with_mapped_port(tcp_port, 8090_u16.tcp())
        .with_mapped_port(http_port, 3000_u16.tcp())
        .with_security_opt(seccomp)
        .start()
        .await
        .expect("iggy container started");

    wait_for_http_ping(http_port).await;
    (container, tcp_port, http_port)
}

/// Returns the shared TCP connection string (`iggy://user:pass@host:port`).
pub async fn shared_url() -> &'static str {
    SHARED_URL
        .get_or_init(|| async {
            if let Ok(url) = std::env::var(EXTERNAL_URL_ENV)
                && !url.trim().is_empty()
            {
                return url.trim().to_string();
            }
            let (tcp_port, _container) = {
                let mut port_out = 0_u16;
                let container = CONTAINER
                    .get_or_init(|| async {
                        let (container, tcp_port, _http_port) = start_iggy_container().await;
                        let _ = CONTAINER_ID.set(container.id().to_string());
                        port_out = tcp_port;
                        container
                    })
                    .await;
                let tcp_port = if port_out != 0 {
                    port_out
                } else {
                    container.get_host_port_ipv4(8090).await.expect("tcp port")
                };
                (tcp_port, container)
            };
            format!("iggy://iggy:iggy@127.0.0.1:{tcp_port}")
        })
        .await
}

/// Dedicated per-test Iggy container supporting hard kill/restart durability checks.
pub struct IsolatedIggy {
    container: ContainerAsync<GenericImage>,
    tcp_url: String,
    http_url: String,
    http_port: u16,
}

impl IsolatedIggy {
    pub async fn start() -> Self {
        let (container, tcp_port, http_port) = start_iggy_container().await;
        Self {
            container,
            tcp_url: format!("iggy://iggy:iggy@127.0.0.1:{tcp_port}"),
            http_url: format!("http://127.0.0.1:{http_port}"),
            http_port,
        }
    }

    #[must_use]
    pub fn tcp_url(&self) -> &str {
        &self.tcp_url
    }

    #[must_use]
    pub fn http_url(&self) -> &str {
        &self.http_url
    }

    #[must_use]
    pub fn container_id(&self) -> &str {
        self.container.id()
    }

    /// Sends SIGKILL, restarts the container on the same ports, and waits for `/ping`.
    pub async fn kill_and_restart(&self) {
        let id = self.container.id();
        let kill = std::process::Command::new("docker")
            .args(["kill", "-s", "KILL", id])
            .output()
            .expect("docker kill -s KILL");
        assert!(
            kill.status.success(),
            "docker kill failed: {}",
            String::from_utf8_lossy(&kill.stderr)
        );
        let start = std::process::Command::new("docker")
            .args(["start", id])
            .output()
            .expect("docker start");
        assert!(
            start.status.success(),
            "docker start failed: {}",
            String::from_utf8_lossy(&start.stderr)
        );
        wait_for_http_ping(self.http_port).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_seccomp_profile_is_single_line_json() {
        let compact = compact_seccomp_profile();
        assert!(compact.starts_with('{'));
        assert!(compact.ends_with('}'));
        assert!(!compact.contains('\n'));
        assert!(!compact.contains('\r'));
        assert!(compact.contains("io_uring_setup"));
    }
}
