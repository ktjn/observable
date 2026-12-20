# Observable on a Raspberry Pi 5

Run the single-container distribution with its `pi` profile on a Raspberry Pi 5 (8 GB) that also
does other work, such as driving a display. Decision record: [ADR-051](../spec/adr/ADR-051-raspberry-pi-single-host-profile.md).

This is a personal, single-host setup for your own non-sensitive telemetry. It keeps the demo's
rules: every port is bound to `127.0.0.1`, credentials are generated per data volume, and there is
no HA. It is not a production deployment.

## What the `pi` profile changes

| Area | Default demo | `DEMO_PROFILE=pi` |
|---|---|---|
| Demo seed data | on | off (`DEMO_SEED=true` turns it back on) |
| ClickHouse system log tables (`query_log`, `metric_log`, `part_log`, ...) | on | off |
| ClickHouse memory | 35 % of host RAM | 1 GiB |
| Iggy memory pool | 4 GiB budget | 512 MiB (Iggy's minimum) |
| Iggy `telemetry.raw.v1`, `telemetry.normalized.v1`, `telemetry.watermarks.v1` | unbounded, 1 GiB segments | 16 MiB segments, 256 MiB cap, 1-day expiry |
| storage-writer flush interval | 500 ms | 10 s |
| storage-writer span retention mutation | hourly | daily |

ClickHouse table TTLs are unchanged: 14 days for spans, span events and metrics, 60 days for logs.
Idle ClickHouse measured on x86: 25.8 MiB written in 5.5 minutes with the default config, 0.4 MiB
with the `pi` overlay (ADR-051).

Iggy retention is set when a topic is created, so it applies to a fresh data directory only.

## Requirements

- Raspberry Pi 5, 8 GB, 64-bit Raspberry Pi OS.
- A USB 3 SSD for Observable's data (blue USB port). Keep the OS on the SD card: if the SSD fails,
  you lose telemetry but the Pi still boots.
- Docker Engine (`curl -fsSL https://get.docker.com | sh`, or Debian's `docker.io` package).
- About 2.5 GiB of RAM and 2 CPU cores for the container.

Check the kernel before installing:

```sh
getconf PAGESIZE                       # 16384 on the Pi 5 kernel; supported
sysctl kernel.io_uring_disabled        # must be 0; Apache Iggy needs io_uring
sudo modprobe configs && zgrep CONFIG_IO_URING /proc/config.gz   # must be =y
```

## 1. Mount the SSD

```sh
lsblk -f                               # find the SSD, e.g. /dev/sda1
sudo mkfs.ext4 -L observable /dev/sda1 # erases the SSD
sudo mkdir -p /mnt/observable
echo 'LABEL=observable /mnt/observable ext4 defaults,noatime,nofail 0 2' | sudo tee -a /etc/fstab
sudo mount /mnt/observable
sudo mkdir -p /mnt/observable/data /etc/observable
```

`nofail` lets the Pi boot without the SSD; the service below then refuses to start instead of
writing to the SD card.

## 2. Get the arm64 image

Either download it from the **Build Single-Container Demo Artifact** workflow
(`.github/workflows/build-demo.yml`, artifact `observable-demo-<tag>-linux-arm64`) and load it:

```sh
sha256sum -c SHA256SUMS
gunzip -c observable-<tag>-linux-arm64.tar.gz | docker load
docker tag observable:<tag> observable:pi
```

or build it on an arm64 machine (slow on the Pi itself; needs `read:packages` access, see
[docs/demo.md](demo.md)):

```sh
DEMO_PLATFORM=linux/arm64 bash scripts/demo-build.sh observable:pi
```

Copy the Iggy seccomp profile from this repository to the Pi:

```sh
sudo cp deploy/iggy/iggy-seccomp.json /etc/observable/iggy-seccomp.json
```

## 3. Run it under systemd

Port 8080 is often taken on a Pi (pi-dashboard's remote control binds it), so the UI is published
on `127.0.0.1:8088` and `DEMO_PUBLIC_URL` must name that port. OTLP stays on 4317/4318.

`/etc/systemd/system/observable.service`:

```ini
[Unit]
Description=Observable (single container, pi profile)
Requires=docker.service
After=docker.service
RequiresMountsFor=/mnt/observable

[Service]
ExecStartPre=-/usr/bin/docker rm -f observable
ExecStart=/usr/bin/docker run --rm --name observable \
  -p 127.0.0.1:8088:8080 \
  -p 127.0.0.1:4317:4317 \
  -p 127.0.0.1:4318:4318 \
  --security-opt seccomp=/etc/observable/iggy-seccomp.json \
  --memory 2560m --memory-swap 2560m \
  --cpus 2 --cpu-shares 256 \
  --log-driver local --log-opt max-size=10m --log-opt max-file=2 \
  -e DEMO_PROFILE=pi \
  -e DEMO_PUBLIC_URL=http://localhost:8088 \
  -e DEMO_LOG_LEVEL=warn \
  -v /mnt/observable/data:/data \
  observable:pi
ExecStop=/usr/bin/docker stop -t 30 observable
Restart=on-failure
RestartSec=30

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now observable
curl -s http://127.0.0.1:8088/demo-healthz | jq .status   # "ready" after a few minutes
docker exec observable observable-demo-credentials        # admin login and API keys
```

`--cpus 2` is the hard limit that leaves two cores for the display; `--cpu-shares` lowers the
container's priority further when the CPU is contended. `--memory-swap` equal to `--memory` keeps
the container from swapping onto the SD card.

## 4. Send telemetry and open the UI

Point the OpenTelemetry Collector's OTLP exporter at `127.0.0.1:4317` (gRPC) or
`http://127.0.0.1:4318` (HTTP) with `Authorization: Bearer <Demo Ingest Key>`.

The UI accepts only a `localhost` origin, so open it from another computer through an SSH tunnel:

```sh
ssh -L 8088:127.0.0.1:8088 pi@<pi-address>
# then browse to http://localhost:8088
```

## 5. Acceptance checks on the Pi

Record these when first installing (ADR-051 leaves them open until done):

1. `demo-healthz` reports `ready` within 5 minutes of `systemctl start`.
2. Idle memory: `docker stats --no-stream observable` under 1.2 GiB.
3. Collector telemetry shows up in the UI within a minute.
4. Disk writes over 24 hours, from the SSD's sectors-written counter (field 10, 512-byte units):

   ```sh
   awk '$3=="sda" {print $10*512/1048576 " MiB written"}' /proc/diskstats   # run now and 24 h later
   ```

5. The display keeps its frame rate with Observable running.

## Upgrades and reset

Replace the image and restart the service; the data volume's format version is checked on start
and an incompatible volume fails without being changed. To start over:

```sh
sudo systemctl stop observable
sudo rm -rf /mnt/observable/data && sudo mkdir /mnt/observable/data
sudo systemctl start observable
```

There is no backup in this setup.
