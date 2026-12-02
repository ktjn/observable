//! decide-access contract (spec/system.yaml `decide-access`, req-decide-access-fail-closed):
//! fail closed, denied and non-existent resources look the same, purpose-bound access needs a purpose,
//! expired or withdrawn elevations are denied.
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

fn elevated(user: Uuid, now: chrono::DateTime<Utc>) -> (PolicySnapshot, Elevation) {
    let e = Elevation {
        id: Uuid::new_v4(),
        tenant_id: Uuid::nil(),
        user_id: user,
        resource_type: "catalog.service".into(),
        max_classification: Classification::Restricted,
        expires_at: now + Duration::minutes(10),
        revoked: false,
    };
    (PolicySnapshot { purpose_rules: vec![], elevation: Some(e.clone()), ..snapshot() }, e)
}

#[test]
fn valid_elevation_lifts_the_ceiling() {
    let (user, now) = (Uuid::new_v4(), Utc::now());
    let p = Principal::user(user);
    let (snap, e) = elevated(user, now);
    assert_eq!(evaluate(&snap, &subject(&p, None, Some(e.id)), &res(Classification::Restricted), now).decision(), Decision::Permit);
}

#[test]
fn expired_revoked_foreign_or_other_tenant_elevation_is_denied() {
    let (user, now) = (Uuid::new_v4(), Utc::now());
    let p = Principal::user(user);
    let (snap, e) = elevated(user, now);
    let restricted = res(Classification::Restricted);
    for bad in [
        Elevation { expires_at: now - Duration::seconds(1), ..e.clone() },
        Elevation { revoked: true, ..e.clone() },
        Elevation { user_id: Uuid::new_v4(), ..e.clone() },
        Elevation { tenant_id: Uuid::new_v4(), ..e.clone() },
    ] {
        let s = PolicySnapshot { elevation: Some(bad.clone()), ..snap.clone() };
        assert_eq!(evaluate(&s, &subject(&p, None, Some(e.id)), &restricted, now).decision(), Decision::Deny, "{bad:?}");
    }
    let s = PolicySnapshot { elevation: None, ..snap };
    assert_eq!(evaluate(&s, &subject(&p, None, Some(e.id)), &restricted, now).decision(), Decision::Deny);
}
