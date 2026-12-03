//! decide-access invariant added by the task's spec patch: A stated purpose counts only when it has at least 8 characters after trimming; a shorter purpose is treated as missing (purpose_missing).
use chrono::{Duration, Utc};
use observable_auth::authz::*;
use uuid::Uuid;

fn snapshot() -> PolicySnapshot {
    PolicySnapshot {
        role: Some("viewer".into()),
        grants: vec![Grant {
            role: "viewer".into(),
            resource_type: "catalog.service".into(),
            action: "read".into(),
            max_classification: Classification::Confidential,
        }],
        purpose_rules: vec![PurposeRule {
            resource_type: "catalog.service".into(),
            action: "read".into(),
            min_classification: Classification::Confidential,
        }],
        elevation: None,
    }
}

fn subject<'a>(p: &'a Principal, purpose: Option<&'a str>, elevation_id: Option<Uuid>) -> Subject<'a> {
    Subject { tenant_id: Uuid::nil(), principal: p, action: "read", purpose, elevation_id }
}

fn res(c: Classification) -> ResourceRef {
    ResourceRef::new("catalog.service", "r1", c)
}

#[test]
fn granted_access_is_permitted() {
    let p = Principal::service("viewer");
    assert_eq!(evaluate(&snapshot(), &subject(&p, None, None), &res(Classification::Internal), Utc::now()).decision(), Decision::Permit);
}

#[test]
fn purpose_bound_access_without_purpose_is_not_permitted() {
    let p = Principal::service("viewer");
    let now = Utc::now();
    assert_eq!(evaluate(&snapshot(), &subject(&p, None, None), &res(Classification::Confidential), now).decision(), Decision::PurposeMissing);
    assert_eq!(evaluate(&snapshot(), &subject(&p, Some("incident-42"), None), &res(Classification::Confidential), now).decision(), Decision::Permit);
}

#[test]
fn above_ceiling_unknown_type_unclassified_and_unknown_principal_are_all_denied_alike() {
    let p = Principal::service("viewer");
    let now = Utc::now();
    let s = subject(&p, Some("incident-42"), None);
    let no_grant = evaluate(&snapshot(), &s, &res(Classification::Restricted), now).decision();
    let unknown_type = evaluate(&snapshot(), &s, &ResourceRef::new("nope", "r1", Classification::Public), now).decision();
    let unclassified = evaluate(&snapshot(), &s, &ResourceRef { classification: None, ..res(Classification::Public) }, now).decision();
    let no_member = evaluate(&PolicySnapshot { role: None, ..snapshot() }, &s, &res(Classification::Public), now).decision();
    assert_eq!([no_grant, unknown_type, unclassified, no_member], [Decision::Deny; 4]);
}

#[test]
fn short_purposes_are_treated_as_missing() {
    let p = Principal::service("viewer");
    let now = Utc::now();
    let conf = res(Classification::Confidential);
    for short in ["", "   ", "x", "audit", "  short  ", "1234567"] {
        let out = evaluate(&snapshot(), &subject(&p, Some(short), None), &conf, now);
        assert_eq!(out.decision(), Decision::PurposeMissing, "{short:?}");
    }
}

#[test]
fn purposes_of_eight_characters_after_trimming_are_accepted() {
    let p = Principal::service("viewer");
    let now = Utc::now();
    let conf = res(Classification::Confidential);
    for ok in ["12345678", "  incident-42  ", "ticket 99"] {
        assert_eq!(evaluate(&snapshot(), &subject(&p, Some(ok), None), &conf, now).decision(), Decision::Permit, "{ok:?}");
    }
    assert_eq!(evaluate(&snapshot(), &subject(&p, None, None), &res(Classification::Internal), now).decision(), Decision::Permit);
}
