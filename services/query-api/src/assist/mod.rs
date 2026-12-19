//! `assist-operations` (W6a/W6b D1-D2): investigation lifecycle, hypotheses, bounded evidence
//! reads, and the incident-discovery worker that starts/links investigations automatically.
//! See docs/w6a-investigation-contract.md. No remediation dispatch, approval or recovery here
//! -- that is W6b's later slices.

pub mod access;
pub mod budget;
pub mod discovery;
pub mod hypotheses;
pub mod investigations;
pub mod lifecycle;
pub mod reads;
pub mod routes;
pub mod significance;
