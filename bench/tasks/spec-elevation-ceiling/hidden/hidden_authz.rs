//! decide-access invariant added by the task's spec patch: An elevation raises the ceiling by at most one classification level above the role's own ceiling for the action; where the role has no ceiling for the action, the elevation's own maximum applies.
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

fn with_elevation(role_max: Option<Classification>, elev_max: Classification, user: Uuid, now: chrono::DateTime<Utc>) -> (PolicySnapshot, Uuid) {
    let e = Elevation { id: Uuid::new_v4(), tenant_id: Uuid::nil(), user_id: user, resource_type: "catalog.service".into(),
                        max_classification: elev_max, expires_at: now + Duration::minutes(10), revoked: false };
    let mut s = PolicySnapshot { purpose_rules: vec![], elevation: Some(e.clone()), ..snapshot() };
    match role_max { Some(m) => s.grants[0].max_classification = m, None => s.grants.clear() }
    if role_max.is_none() { s.grants.push(Grant { role: "viewer".into(), resource_type: "catalog.service".into(), action: "write".into(), max_classification: Classification::Public }); }
    (s, e.id)
}

#[test]
fn elevation_raises_the_ceiling_by_at_most_one_level() {
    let (user, now) = (Uuid::new_v4(), Utc::now());
    let p = Principal::user(user);
    let (s, id) = with_elevation(Some(Classification::Internal), Classification::Restricted, user, now);
    let d = |c| evaluate(&s, &subject(&p, None, Some(id)), &res(c), now).decision();
    assert_eq!(d(Classification::Confidential), Decision::Permit);
    assert_eq!(d(Classification::Restricted), Decision::Deny);
    let (s, id) = with_elevation(Some(Classification::Public), Classification::Restricted, user, now);
    let d = |c| evaluate(&s, &subject(&p, None, Some(id)), &res(c), now).decision();
    assert_eq!((d(Classification::Internal), d(Classification::Confidential)), (Decision::Permit, Decision::Deny));
}

#[test]
fn elevation_never_exceeds_its_own_maximum_and_stands_alone_without_a_role_ceiling() {
    let (user, now) = (Uuid::new_v4(), Utc::now());
    let p = Principal::user(user);
    let (s, id) = with_elevation(Some(Classification::Internal), Classification::Internal, user, now);
    assert_eq!(evaluate(&s, &subject(&p, None, Some(id)), &res(Classification::Confidential), now).decision(), Decision::Deny);
    let (s, id) = with_elevation(None, Classification::Restricted, user, now);
    assert_eq!(evaluate(&s, &subject(&p, None, Some(id)), &res(Classification::Restricted), now).decision(), Decision::Permit);
}
