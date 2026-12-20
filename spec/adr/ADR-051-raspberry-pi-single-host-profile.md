# ADR-051: Raspberry Pi Single-Host Profile of the Demo Distribution

**Date:** 2026-12-20  
**Status:** Proposed  
**Authors:** Claude Code (for ktjn)  
**Deciders:** ktjn  
**Superseded by:**  
**Review date:** 2027-03-20  

## Context

The owner wants to run Observable on a Raspberry Pi 5 (4 × Cortex-A76, 8 GB RAM) that also drives a
wall display, receiving OTLP on loopback from a local OpenTelemetry Collector. The Pi boots from a
64 GB SD card; Observable's data goes on a USB 3 SSD.

Facts checked on 2026-12-20:

- Every base image pinned in `Dockerfile.demo` (ClickHouse 26.12, Apache Iggy 0.10.0, Zitadel v4.22.1,
  PostgreSQL 19, Rust 1.100.1, Node 26, uv 0.14.0) is a multi-arch index with `arm64`. The only
  amd64 restriction is in `build-demo.yml`, `release-artifacts.yml` and `scripts/demo-build.sh`.
- Pi 5's Raspberry Pi OS kernel uses 16 KiB pages. ClickHouse's aarch64 jemalloc is built for 64 KiB
  pages, Iggy uses mimalloc, Observable's Rust services use the system allocator and Zitadel is Go, so
  none should depend on 4 KiB pages. Not yet confirmed on hardware.
- An idle ClickHouse 26.12 with `clickhouse-demo.xml` wrote 25.8 MiB in 5.5 minutes (about 6.7 GiB a
  day), almost all from its own system log tables. With the Pi overlay below it wrote 0.4 MiB in the
  same period and used 121 MiB RSS instead of 198 MiB (`/proc/<pid>/io` `write_bytes`, Docker on an
  x86 VM; see the PR for the method).
- Iggy topics are created with unlimited size and no expiry, and Iggy deletes only sealed segments, so
  with the default 1 GiB segment size a low-volume topic never frees space.

ADR-010 allows the single-container image only for local evaluation with synthetic data. DD-06 of
`spec/single-container-demo.md` already allows users to ingest their own non-sensitive telemetry.

## Decision

Add a `pi` runtime profile to the single-container distribution (`DEMO_PROFILE=pi`) and build that
image natively for `linux/arm64`. The profile is permitted for one person's own, non-sensitive home
telemetry on a single host, with the same loopback-only publication, generated credentials and
volume format guard as the demo. It is not a production, HA or multi-user topology.

The profile:

- turns off ClickHouse system log tables and caps ClickHouse at 1 GiB (`deploy/demo/config/clickhouse-pi.xml`);
- caps Iggy's memory pool at its 512 MiB minimum;
- creates `telemetry.raw.v1`, `telemetry.normalized.v1` and `telemetry.watermarks.v1` with 16 MiB
  segments, a 256 MiB size cap and 1-day expiry; `deployment.markers.v1` stays unbounded because
  ingest-gateway replays it from the earliest offset;
- flushes storage-writer every 10 s and runs the span-retention mutation daily;
- disables the demo seed by default.

Resource caps (container memory and CPU weight) are set by the host's `docker run`/systemd unit
(`docs/raspberry-pi.md`), not by the image.

## Consequences

**Easier:** Observable runs on the same box as the telemetry source; disk writes and memory are
bounded; the arm64 image is a CI artifact instead of a local experiment.  
**Harder:** A second architecture in the demo build; arm64 regressions only show up in the
`build-demo` workflow or on hardware. Telemetry can be lost if consumers fall more than a day or
256 MiB behind.  
**Constrained:** Iggy retention applies only to topics created on a fresh volume (`segment_size` is
create-only). The profile keeps the demo's loopback-only origin, so the UI is reached through an SSH
tunnel; LAN exposure needs a separate decision.

## Alternatives Considered

### Option A: Observable on another home machine, Pi ships telemetry over the LAN
Works today with published amd64 images and keeps the Pi lean. Rejected by the owner because no
always-on x86 machine is planned; remains the fallback if the Pi's display stutters.

### Option B: Data on the SD card
No purchase, but the SD card is the display's boot disk; wear or corruption would take the dashboard
down. Rejected in favour of a USB SSD.

### Option C: Multi-container Compose stack on arm64
About 1.5 GB idle and nine extra containers to manage; the single-container image already runs the
same binaries under one supervisor. Rejected.

### Option D: QEMU-emulated arm64 build on amd64 runners
Building the Rust workspace under emulation takes hours. Rejected for native `ubuntu-24.04-arm` runners.

## Related

- [ADR-010](ADR-010-deployment-model.md): demo distribution exception, amended by this ADR
- [ADR-050](ADR-050-iggy-queue-backbone.md): Apache Iggy, io_uring and seccomp
- [spec/single-container-demo.md](../single-container-demo.md): DD-06, DD-07
- [docs/raspberry-pi.md](../../docs/raspberry-pi.md)
