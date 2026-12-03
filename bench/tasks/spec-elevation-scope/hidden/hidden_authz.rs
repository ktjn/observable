//! decide-access invariant added by the task's spec patch: An elevation applies only to the resource type it names: a request for another resource type that names the elevation is denied with reason elevation_invalid, even where the role's own grant would permit it.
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

fn elevation(user: Uuid, now: chrono::DateTime<Utc>, ty: &str, max: Classification) -> Elevation {
    Elevation { id: Uuid::new_v4(), tenant_id: Uuid::nil(), user_id: user, resource_type: ty.into(), max_classification: max,
                expires_at: now + Duration::minutes(10), revoked: false }
}

#[test]
fn elevation_for_another_resource_type_is_denied_even_when_the_role_grant_permits() {
    let (user, now) = (Uuid::new_v4(), Utc::now());
    let p = Principal::user(user);
    let e = elevation(user, now, "catalog.other", Classification::Restricted);
    let snap = PolicySnapshot { purpose_rules: vec![], elevation: Some(e.clone()), ..snapshot() };
    let mut snap2 = snap.clone();
    snap2.grants.push(Grant { role: "viewer".into(), resource_type: "catalog.other".into(), action: "read".into(), max_classification: Classification::Public });
    for s in [&snap, &snap2] {
        let out = evaluate(s, &subject(&p, None, Some(e.id)), &res(Classification::Internal), now);
        assert_eq!(out.decision(), Decision::Deny);
        assert_eq!(out.reason(), Some("elevation_invalid"));
    }
}

#[test]
fn elevation_for_the_requested_resource_type_still_lifts_the_ceiling() {
    let (user, now) = (Uuid::new_v4(), Utc::now());
    let p = Principal::user(user);
    let e = elevation(user, now, "catalog.service", Classification::Restricted);
    let snap = PolicySnapshot { purpose_rules: vec![], elevation: Some(e.clone()), ..snapshot() };
    assert_eq!(evaluate(&snap, &subject(&p, None, Some(e.id)), &res(Classification::Restricted), now).decision(), Decision::Permit);
    assert_eq!(evaluate(&snap, &subject(&p, None, None), &res(Classification::Internal), now).decision(), Decision::Permit);
}
