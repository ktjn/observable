from __future__ import annotations
import argparse, ast, codecs, fnmatch, hashlib, io, json, os, re, subprocess, sys, tarfile, tempfile, tomllib, yaml
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import date, datetime
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Annotated, Literal
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, ValidationError, create_model, model_validator

RANK = {"public": 0, "internal": 1, "confidential": 2, "restricted": 3}
STATUS = ["draft", "specified", "verified", "deprecated"]
STAGES = ["inventory", "discovery", "architecture", "verification", "release"]

# Invariant ID: (stage, waiver kind, rule); mirrored in spec.md § 11. COMPAT rules are checked by --compat.
INVARIANTS = {
    "REF-01": ("inventory", None, "IDs are unique within each entity type."),
    "REF-02": ("inventory", None, "Requirement and risk targets resolve to exactly one system, component, capability or data model."),
    "REF-03": ("inventory", None, "Provided capabilities exist."),
    "IMP-01": ("inventory", None, "Imports have unique IDs; qualified capability references resolve to a pinned import and are provided only by external components."),
    "REF-04": ("inventory", None, "Owned data models exist."),
    "REF-05": ("inventory", None, "Bindings and via entries name required capabilities."),
    "REF-06": ("inventory", None, "Requirement relationships reference existing requirements."),
    "REF-07": ("inventory", None, "Evidence references an existing requirement."),
    "REF-08": ("inventory", None, "Evidence subjects exist."),
    "REF-09": ("inventory", None, "Risk mitigations reference existing requirements."),
    "REF-10": ("inventory", None, "Data model owners are existing components."),
    "REF-11": ("inventory", None, "Lineage references existing data models."),
    "REF-12": ("inventory", None, "Declassification references an existing requirement."),
    "REF-13": ("inventory", None, "Interfaces reference existing data models."),
    "REF-14": ("inventory", None, "Subject bindings name existing subjects and non-empty source revisions."),
    "REF-15": ("inventory", None, "Evidence names an existing run."),
    "DATA-01": ("inventory", None, "External data sources are registered."),
    "DATA-02": ("architecture", None, "Owners list their data models in owns_data."),
    "DATA-03": ("architecture", "shared-data-ownership", "Each data model has exactly one owning component."),
    "DATA-04": ("architecture", None, "Derived data keeps its sources' classification unless declassified by an active requirement."),
    "DATA-05": ("architecture", None, "Data classifications are known before architecture acceptance."),
    "DATA-06": ("inventory", None, "Unknown classifications name an active review requirement; declared reviews resolve."),
    "DATA-07": ("architecture", "shared-storage", "Data models of different owners do not share a namespace or storage_role."),
    "DATA-08": ("architecture", "hidden-channel", "With system.lineage_channel required, a data model derived from another owner's model has a dependency path between the two owners (pull, push, via or mediated)."),
    "EV-01": ("inventory", None, "Model-check evidence states its bounds."),
    "EV-02": ("inventory", None, "Superseding evidence passes and supersedes failed evidence of the same requirement."),
    "EV-03": ("inventory", None, "Supersession states a reason."),
    "EV-04": ("release", None, "Release evidence matches the subject version and any declared source binding, with timestamp and verifier."),
    "EV-05": ("release", None, "Release evidence has no skipped checks."),
    "EV-06": ("inventory", None, "Evidence criteria name criteria of the verified requirement."),
    "EV-07": ("inventory", None, "Evidence methods are allowed for the requirement's holder when system.evidence_methods declares it."),
    "EV-08": ("verification", None, "With system.evidence_policy.require_criteria, every evidence record names the criteria it covers."),
    "EV-09": ("verification", None, "Evidence passed agrees with its measurements against criterion thresholds, and passing evidence records each threshold metric it covers."),
    "RISK-01": ("inventory", None, "Waivers require mitigation or acceptance, mitigating requirements and an expiry."),
    "RISK-02": ("inventory", None, "Waivers have not expired."),
    "RISK-03": ("release", None, "Mitigated and avoided risks name mitigating requirements."),
    "RISK-04": ("release", None, "Mitigating requirements are verified."),
    "RISK-05": ("release", None, "Avoided risks carry no residual risk."),
    "RISK-06": ("release", None, "Transferred risks name the receiving party."),
    "RISK-07": ("release", None, "Accepted and transferred risks record residual acceptance."),
    "RISK-08": ("release", None, "No waivers remain."),
    "STAT-01": ("discovery", None, "Capabilities are at least specified."),
    "STAT-02": ("architecture", None, "Components are at least specified."),
    "STAT-03": ("verification", None, "Active requirements are at least specified."),
    "STAT-04": ("release", None, "System, capabilities, components and active requirements are verified or deprecated."),
    "CAP-01": ("discovery", None, "Capabilities define preconditions or postconditions, invariants and failure modes."),
    "CAP-02": ("architecture", None, "Capabilities required across components declare an interface."),
    "CAP-03": ("architecture", None, "Interfaces define operation, idempotent, auth and map errors to failure modes."),
    "CAP-04": ("verification", None, "Active capabilities have requirements."),
    "CAP-05": ("architecture", None, "A capability's defined_by names an internal component that requires it, in the same or a higher layer than its providers; contract_paths need defined_by."),
    "COMP-01": ("architecture", None, "Components provide at least one capability."),
    "COMP-02": ("architecture", None, "Component layers are declared."),
    "COMP-03": ("architecture", "context-budget", "Components fit the context budget."),
    "COMP-04": ("architecture", None, "Required capabilities resolve to exactly one compatible provider."),
    "COMP-05": ("architecture", "layer-violation", "Components depend only on the same or lower layers."),
    "COMP-06": ("architecture", "dependency-cycle", "Component dependencies are acyclic."),
    "COMP-07": ("architecture", None, "Active components do not require deprecated capabilities."),
    "COMP-08": ("verification", None, "Test evidence for a component that declares test_paths comes from files or selectors under them."),
    "COMP-09": ("verification", None, "A unit-scoped component that declares test_paths has a fake under them (file or selector) for each required capability."),
    "COMP-10": ("release", None, "A capability that a consumer fakes has a verified contract requirement."),
    "COMP-11": ("architecture", None, "External components declare no layer, domain, requires, test_paths or fakes."),
    "COMP-12": ("verification", None, "A component's formal_assessment names indicators when it applies, a rationale when it does not, and cites existing model-check or proof evidence."),
    "COMP-13": ("release", None, "A component assessed as needing formal verification has passing model-check or proof evidence, or an accepted risk on it named by formal_assessment.risk."),
    "COMP-14": ("architecture", "layer-policy", "Dependencies follow system.layer_policy: no skipped layers when skip is deny, none within a layer when same_layer is deny."),
    "DOM-01": ("architecture", None, "Component domains and domain uses are declared."),
    "DOM-02": ("architecture", "domain-violation", "Cross-domain dependencies are declared in Domain.uses."),
    "DOM-03": ("architecture", "dependency-cycle", "Domain uses are acyclic."),
    "DOM-04": ("architecture", "neutral-layer", "A component in a domain-neutral layer neither requires capabilities of another domain's components nor owns data derived from another domain's data."),
    "REQ-01": ("verification", "verification-category", "Active requirements cover all required verification categories (all ten unless `system.verification_categories` narrows them)."),
    "REQ-02": ("verification", None, "Requirement dependencies and refinements are acyclic."),
    "REQ-03": ("verification", None, "Requirement conflicts are resolved by an active requirement."),
    "REQ-04": ("release", None, "Obligated requirements have no unsuperseded failing evidence for their version."),
    "REQ-05": ("release", None, "Obligated (mandatory, declassifying, resolving) requirements have passing evidence for their version."),
    "REQ-06": ("release", None, "Dependencies of obligated and mitigating requirements are verified."),
    "REQ-07": ("verification", None, "Requirement kind matches its verification category."),
    "REQ-08": ("release", None, "Obligation passes to refining requirements, and obligated or mitigating requirements are refined only by verified requirements."),
    "REQ-09": ("inventory", None, "`superseded_by` is set only on deprecated requirements and names an active requirement."),
    "REQ-10": ("inventory", None, "Criterion IDs are unique within a requirement."),
    "REQ-11": ("inventory", None, "`applies_to` is set only on a requirement targeting the system, and `has_interface` only with kind `capability`."),
    "EXP-01": ("inventory", None, "Experience, view, interaction and scenario IDs are unique."),
    "EXP-02": ("inventory", None, "Experience references to requirements, capabilities, views, entries, interactions, state sets and view states resolve, and each interaction has exactly one source."),
    "EXP-03": ("architecture", None, "Interactions have an observable outcome and a trigger offered by their source view."),
    "EXP-04": ("architecture", None, "View states state their handling, and interaction failure modes map to a state of the source or target view."),
    "EXP-05": ("verification", None, "Critical experiences exercise every interaction in a scenario, and every interaction with failure modes in a negative scenario."),
    "EXP-06": ("inventory", None, "Normative visual references declare a version and an acceptance authority."),
    "EXP-07": ("release", None, "Requirements verifying scenarios and constraints of critical experiences have passing evidence."),
    "EXP-08": ("verification", None, "Exhaustive critical experiences exercise every realized requirement in a scenario or give a reason in not_exercised."),
    "EXP-09": ("verification", None, "Every action of a view used by an exhaustive critical experience triggers an interaction."),
    "EXP-10": ("verification", None, "Every view-specific state of a view used by an exhaustive critical experience is reached by a scenario."),
    "EXP-11": ("verification", None, "In critical experiences, each failure mode's state is reached by a negative scenario of that interaction."),
    "EXP-12": ("verification", None, "In critical experiences, a negative scenario exercises exactly one interaction, and a scenario's states belong to the views its interactions connect."),
    "COMPAT-01": (None, None, "Preconditions are not strengthened."),
    "COMPAT-02": (None, None, "Postconditions are not removed."),
    "COMPAT-03": (None, None, "Invariants are not removed."),
    "COMPAT-04": (None, None, "Failure modes are not added."),
    "COMPAT-05": (None, None, "Data model fields are not removed."),
    "COMPAT-06": (None, None, "Data model field types are unchanged."),
    "COMPAT-07": (None, None, "Data model classification is unchanged."),
    "COMPAT-08": (None, None, "Breaking changes bump the major version."),
    "COMPAT-09": (None, None, "Capabilities are deprecated before removal."),
    "COMPAT-10": (None, None, "Requirement obligations change only with a version bump."),
}
CATEGORIES = ["functional", "semantic", "contract", "serialization", "concurrency",
              "performance", "scalability", "resilience", "security", "observability"]
Status = Literal["draft", "specified", "verified", "deprecated"]

class M(BaseModel):
    model_config = ConfigDict(extra="forbid")

def F(d: str, default=...): return Field(default, description=d)

def _digest(v):
    """YAML reads an unquoted all-digit digest as a number (leading zeros are lost or read as octal, so it cannot be coerced back)."""
    if isinstance(v, int) and not isinstance(v, bool): raise ValueError("SHA-256 must be a quoted string (YAML read it as a number)")
    return v

Digest = Annotated[str, BeforeValidator(_digest)]

def _revision(v):
    """YAML reads an unquoted all-digit revision as a number (leading zeros are lost or read as octal, so it cannot be coerced back)."""
    if isinstance(v, int) and not isinstance(v, bool): raise ValueError("revision must be a quoted string (YAML read it as a number; write revision: \"0000000\")")
    return v

ID, VER, ST = F("Stable identity, unique per entity type (§ 11)."), F("Dot-separated integer version (§ 10)."), F("Lifecycle status (§ 10).", "draft")

class Budget(M):
    """Context budget limits per component (§ 3)."""
    max_provides: int = F("Max provided capabilities.", 5)
    max_requires: int = F("Max required capabilities.", 8)
    max_owns_data: int = F("Max owned data models.", 4)

class Domain(M):
    """Cohesive group of components (bounded context), orthogonal to layers (§ 2)."""
    id: str = ID
    description: str = F("Purpose and boundary.", "")
    uses: list[str] = F("Domains this domain's components may depend on (§ 2).", [])
    terms: dict[str, str] = F("Glossary: term -> definition in this domain; IDs of data models and capabilities use terms, and --report duplicates lists terms defined twice, duplicated concepts and rules, and terms used outside their domain (§ 2).", {})

class Layer(M):
    """Layer with its responsibility and the dependencies its own code must not name (§ 2)."""
    id: str = ID
    description: str = F("Responsibility of the layer, whatever the layering model (application tiers, abstraction levels, protocol stack, dependency order).", "")
    domain_neutral: bool = F("The layer is shared by all domains and must not become a hidden integration point between them: its components neither require another domain's capabilities nor own data derived from another domain's data (DOM-04) (§ 2).", False)
    forbids: list[str] = F("Package or import globs this layer's own code must not depend on (e.g. tokio, rand, 'sqlalchemy*'); --check-drift matches them by name against Cargo, package.json, Python import and --deps dependencies, third-party ones included; transitive dependencies are not checked (§ 2).", [])

class LayerPolicy(M):
    """Which downward dependencies the layering permits (§ 2); upward ones are always COMP-05 violations."""
    skip: Literal["allow", "deny"] = F("deny: a component may depend only on its own or the next lower layer (protocol stacks, strictly layered engines) (COMP-14).", "allow")
    same_layer: Literal["allow", "deny"] = F("deny: components of one layer must not depend on each other (sibling plug-ins, drivers) (COMP-14).", "allow")

class Refinement(M):
    """Declared deviation of this spec from a baseline import (§ 12)."""
    path: str = F("Changed or removed baseline element, e.g. 'requirements/R-1/criteria' or 'experiences/UX-1/scenarios/s1'; covers everything below it.")
    reason: str = Field(min_length=1, description="Why the baseline element changes.")
    decision: str = Field(min_length=1, description="Decision record, review or ADR approving the change.")

class SpecImport(M):
    """Pinned reference to another system's specification (§ 2): its capabilities are referenced as '<id>:<capability>' instead of copied, or (mode baseline) its requirements, risks and experiences are adopted with declared deviations."""
    id: str = ID
    path: str = F("Path to the imported spec, relative to this spec's directory.")
    version: str = F("Imported system.version this pin was taken from.")
    capabilities: dict[str, str] = F("Referenced capability ID -> pinned version.", {})
    sha256: Digest | None = F("Optional SHA-256 of the imported spec file bytes.", None)
    link: str | None = F("URL of the repository that owns the imported spec; no revision (the pin is version + sha256). Used for clone hints and --workspace link agreement (§ 12).", None)
    mode: Literal["capabilities", "baseline"] = F("capabilities: reference capabilities; baseline: this spec adopts the imported requirements, risks, views, experiences and state sets, and --check-imports reports undeclared changes or removals (§ 12).", "capabilities")
    artifacts: dict[str, Digest] = F("Baseline files relative to the imported spec's directory -> SHA-256 of their exact bytes (--check-imports).", {})
    allow_fields: dict[Literal["requirements", "risks", "views", "experiences"], list[str]] = F("Fields that may differ from the baseline per kind, e.g. requirements: [target, version] when retargeted.", {})
    id_prefix: dict[Literal["requirements", "risks"], str] = F("Prefix this spec adds to baseline IDs per kind, e.g. risks: 'up-'.", {})
    refinements: list[Refinement] = F("Declared changes or removals of baseline content; additions need none.", [])

class Member(M):
    """Spec checked out in a workspace (§ 12)."""
    id: str = ID
    path: str = F("Member spec file, relative to the workspace file.")
    link: str | None = F("URL of the repository that owns the member spec.", None)
    stage: Literal[tuple(STAGES)] | None = F("Optional per-member validation stage override for mixed-maturity workspaces (§ 12).", None)

class Workspace(M):
    """Super-repo manifest: independently owned specs checked out side by side (§ 12)."""
    id: str = ID
    members: list[Member] = F("Member specs.", [])

Method = Literal["test", "proof", "model-check", "analysis", "inspection"]

class EvidencePolicy(M):
    """Project evidence policy enforced by the validator (§ 8); evidence sufficiency remains project policy."""
    require_criteria: bool = F("Every evidence record names the criteria it covers; a record without criteria no longer covers the whole requirement (EV-08).", False)

class Acceptance(M):
    """Recorded human acceptance decision, separate from the stage gate passing (§ 11)."""
    stage: Literal[tuple(STAGES)] = F("Stage accepted at.", "release")
    accepted_by: str = F("Role or person who accepted.")
    accepted_on: date = F("Acceptance date (YYYY-MM-DD).")
    revision: Annotated[str, BeforeValidator(_revision)] = F("Source revision accepted (quote an all-digit value); subject_bindings at another revision and, with --root in a git checkout, commits since it that touch a component's source_paths or the spec are reported as changes after acceptance; an unknown or non-ancestor revision is reported.")
    scope: str = F("What was accepted (e.g. the release scope or slice).", "")
    notes: str = F("Conditions, deferred items or the decision record.", "")

class SystemDef(M):
    """System: composition of components (§ 2)."""
    id: str = ID
    version: str = VER
    status: Status = ST
    layers: list[str | Layer] = F("Layers, highest first; dependencies point downward. A name, or a Layer with its description and forbidden dependencies (§ 2).", [])
    domains: list[Domain] = F("Domains; unordered, each may span layers (§ 2).", [])
    external_sources: list[str] = F("Registered external data sources (§ 5).", [])
    imports: list[SpecImport] = F("Pinned references to other systems' specs; their capabilities are used as '<id>:<capability>' (§ 2).", [])
    exports: list[str] | None = F("Capability IDs exposed to importing or parent specs; None exports all (§ 2).", None)
    quality_attributes: dict[str, str] = F("Measurable quality attributes (§ 9).", {})
    verification_categories: list[Literal[tuple(CATEGORIES)]] | None = Field(None, min_length=1, description="Verification categories REQ-01 requires; default all 10. Omitted categories are reported (§ 11).")
    context_budget: Budget = F("Component size limits (§ 3).", Budget())
    evidence_policy: EvidencePolicy = F("Optional evidence policy (EV-08) (§ 8).", EvidencePolicy())
    evidence_methods: dict[str, list[Method]] = F("Requirement holder -> allowed evidence methods (EV-07); holders not listed are unrestricted (§ 8).", {})
    release_scope: list[str] = F("Priorities in scope at release; other active requirements are deferred, not passed (§ 11).", [])
    acceptance: Acceptance | None = F("Recorded acceptance decision; passing the stage does not imply it, and the validator reports when the record is stale (§ 11).", None)
    @property
    def layer_ids(self) -> list[str]: return [l if isinstance(l, str) else l.id for l in self.layers]

    def layer(self, lid: str | None) -> Layer | None:
        """The Layer named `lid` (a plain name becomes a Layer without description or forbids)."""
        return next((Layer(id=l) if isinstance(l, str) else l for l in self.layers if (l if isinstance(l, str) else l.id) == lid), None)

    lineage_channel: Literal["optional", "required"] = F("required: a data model derived from another owner's model needs a dependency path between the owners, else the copy is fed through a hidden channel (DATA-08) (§ 5).", "optional")
    layer_policy: LayerPolicy = F("Whether dependencies may skip layers or stay within one; default allows both (COMP-14) (§ 2).", LayerPolicy())
    field_naming: Literal["exact", "normalized"] = F("How --check-drift compares data model fields with schema properties: exact names, or case- and separator-insensitive (cart_id = cartId = CartId) (§ 5).", "exact")

class Interface(M):
    """Interface contract of an exposed capability (§ 4)."""
    operation: str = F("Operation identifier or endpoint, e.g. 'POST /v1/orders'.", "")
    mode: Literal["sync", "async"] = F("Interaction mode.", "sync")
    publish: bool = F("Provider publishes events that consumers subscribe to, typically through a mediator (via); otherwise consumers initiate calls or streams.", False)
    request: str | list[str] | None = F("Request DataModel ID(s).", None)
    response: str | list[str] | None = F("Response DataModel ID(s).", None)
    idempotent: bool | None = F("Whether repeated calls have the same effect.", None)
    idempotency_strategy: Literal["token", "natural_key", "replacing_merge_tree", "outbox"] | None = F("Concrete idempotency mechanism for storage or async writes.", None)
    auth: str = F("Authentication/authorization requirement.", "")
    errors: dict[str, int | str] = F("Failure mode -> status code or event; keys equal failure_modes.", {})

class Capability(M):
    """Implementation-independent functionality with a contract (§ 4)."""
    id: str = ID
    version: str = VER
    status: Status = ST
    description: str = F("Human-readable purpose.", "")
    preconditions: list[str] = F("Contract preconditions.", [])
    postconditions: list[str] = F("Contract postconditions.", [])
    invariants: list[str] = F("Contract invariants.", [])
    failure_modes: list[str] = F("Named failure modes.", [])
    interface: Interface | None = F("Interface contract; required when another component requires this capability.", None)
    defined_by: str | None = F("Consumer component that owns the contract (a port, a plug-in API) implemented by lower-layer providers; it requires the capability (CAP-05) (§ 4).", None)
    contract_paths: list[str] = F("Repository-relative files or directories of defined_by's code holding the contract; --check-drift accepts a provider's imports of them, and only of them (§ 4).", [])

class MockBinding(M):
    """Provider-owned, programmable substitute for one capability."""
    path: str = F("Repository-relative mock adapter path.")
    contract_suite: list[str] = F("Argv executed in real and mock modes against the same contract.")
    scenarios: list[str] = F("Scenarios supported by the programmable mock (reviewed by its suite).", [])

FORMAL_INDICATORS = ("concurrency", "distributed-state", "financial-transactions", "safety-critical", "state-machine", "protocol")

class FormalAssessment(M):
    """Outcome of the per-component formal verification assessment (constitution § Formal Verification)."""
    applies: bool = F("Whether formal verification applies to the component.")
    indicators: list[Literal[FORMAL_INDICATORS]] = F("Indicators that apply; required when `applies`.", [])
    rationale: str = F("Why it applies or does not; required when it does not.", "")
    evidence: list[str] = F("Evidence IDs (method model-check or proof) that carry it out.", [])
    risk: str | None = F("Risk ID (treatment acceptance, residual_accepted, targeting this component or a capability it provides) that accepts the missing model evidence; COMP-13 requires evidence or this at release.", None)

class Component(M):
    """Independent logical unit providing capabilities (§ 3)."""
    id: str = ID
    version: str = VER
    status: Status = ST
    description: str = F("Human-readable purpose.", "")
    owner: str | None = F("Accountable role or team (a reference; not validated) (§ 3).", None)
    layer: str | None = F("One of system.layers.", None)
    domain: str | None = F("One of system.domains.", None)
    consistency: Literal["strong", "eventual"] = F("Consistency guarantee.", "strong")
    provides: list[str] = F("Provided capability IDs.", [])
    requires: list[str] = F("Required capability IDs or 'id@^version' (§ 10).", [])
    test_requires: list[str] = F("Capabilities used only by this component's tests (integration scope); resolved like requires, exempt from layer, cycle and domain rules, context slices and fakes (§ 3).", [])
    owns_data: list[str] = F("Owned DataModel IDs.", [])
    bindings: dict[str, str] = F("Required capability ID -> provider component ID.", {})
    source_paths: list[str] = F("Implementation directories or modules (§ 3).", [])
    fakes: dict[str, str] = F("Required capability ID -> test double under test_paths that stands in for its provider (§ 3).", {})
    provided_mocks: dict[str, MockBinding] = F("Provided capability ID -> programmable mock adapter and shared real/mock contract suite (optional isolation methodology).", {})
    standalone_harness: list[str] = F("Command argv to run this component with dependency substitutes, without real internal providers (optional isolation methodology).", [])
    test_paths: list[str] = F("Directories or files holding this component's own tests, or `tool::selector` entries (e.g. `nextest::-p crate`) for package-level runners; test evidence for it must come from here (§ 3).", [])
    context_budget: dict[Literal["max_provides", "max_requires", "max_owns_data"], int] = F("Per-component override of system.context_budget limits (§ 3).", {})
    external: bool = F("Provider outside this system (platform, third-party API): provides only; exempt from layers, domains, budgets and tests; a drift target whose own sources are not scanned (§ 3).", False)
    realized_by: str | None = F("Import ID of the child subsystem specification realizing this component (§ 3).", None)
    via: dict[str, str] = F("Required capability ID -> required capability mediating it at runtime (e.g. a transaction platform); no direct code dependency expected (§ 3).", {})
    formal_assessment: FormalAssessment | None = F("Recorded formal verification assessment; none means unassessed (listed by the validator, COMP-12 checks a recorded one).", None)
    test_scope: Literal["unit", "integration"] = F("unit: tests use fakes only; integration: tests may also use providers of required capabilities (§ 3).", "unit")

class DataModel(M):
    """Owned data structure with lineage and classification (§ 5)."""
    id: str = ID
    version: str = VER
    owner: str = F("Owning component ID; must list this model in owns_data.")
    classification: Literal["unknown", "public", "internal", "confidential", "restricted"] = F("Classification; unknown requires review and is inventory-only.", "unknown")
    classification_review: str | None = F("Active requirement resolving an unknown/provisional classification.", None)
    namespace: str | None = F("Physical schema or database namespace prefix (e.g. 'auth', 'control'); not shared with another owner's models (DATA-07).", None)
    storage_role: str | None = F("Dedicated database/storage role with access permissions (e.g. 'observable_auth_role'); not shared with another owner's models (DATA-07).", None)
    fields: dict[str, str] = F("Field name -> type description.")
    derived_from: list[str] = F("Source DataModel IDs (lineage).", [])
    external_source: str | None = F("Entry in system.external_sources.", None)
    schema_path: str | None = F("Physical schema artifact (§ 5); an optional fragment names the type for --check-drift: 'file.json#/$defs/Cart' (JSON Pointer) or 'file.mdl#Cart' (aggregate, entity, event, value, record or projection).", None)
    declassified_by: str | None = F("Verified requirement authorizing lower classification than sources.", None)

class Threshold(M):
    """Numeric bound on a measured metric, e.g. p95_ms < 150 (§ 6)."""
    metric: str = F("Metric name; evidence records its value under this key in `measurements`.")
    op: Literal["<", "<=", ">", ">=", "=="] = F("Comparison the measured value must satisfy against `value`.")
    value: float = F("Bound.")
    unit: str | None = F("Unit label for readers (not interpreted).", None)

class Criterion(M):
    """Acceptance criterion with a stable ID; evidence may name it by ID or text (§ 6)."""
    id: str = F("Stable criterion ID, unique within the requirement (REQ-10).")
    text: str = F("The criterion.")
    threshold: Threshold | None = F("Optional structured numeric bound checked against evidence `measurements` (EV-09).", None)

class Selector(M):
    """Entities a system-wide requirement applies to (§ 6): all of `kind` that match every given filter. domain, layer and external are read from the entity's component (its provider or owner for capabilities and data models)."""
    kind: Literal["capability", "component", "data_model"] = F("Entity kind.")
    has_interface: bool | None = F("Capabilities only: declares (true) or lacks (false) an interface.", None)
    domain: str | None = F("Component domain.", None)
    layer: str | None = F("Component layer.", None)
    external: bool | None = F("Component is (true) or is not (false) external.", None)

class Requirement(M):
    """Expected behavior or constraint with acceptance criteria (§ 6)."""
    id: str = ID
    version: str = VER
    target: str = F("System, component, capability or data model ID.")
    status: Status = F("Lifecycle status; 'deprecated' requirements are inactive (§ 6).", "draft")
    statement: str | None = F("The obligation itself; criteria then hold only its acceptance checks (§ 6).", None)
    priority: str | None = F("Project-defined phase or priority, e.g. P0; independent of mandatory and without effect on stage invariants (§ 6).", None)
    owner: str | None = F("Accountable role or approver (a reference; not validated) (§ 6).", None)
    holder: str | None = F("Who carries the obligation, e.g. platform, organization or process; system.evidence_methods may restrict evidence methods per holder (EV-07) (§ 6).", None)
    applies_to: Selector | None = F("System-wide requirement: every selected entity needs its own evidence naming it as Evidence.subject_id; a new matching entity is uncovered until then (§ 6).", None)
    proposed: bool = F("Proposed, not yet agreed: passes the stages as specified, is reported as proposed and is deferred (never passed) at release (§ 6).", False)
    superseded_by: str | None = F("Active requirement that replaces this deprecated one (REQ-09) (§ 6).", None)
    kind: Literal["functional", "non-functional"] = F("Property kind.", "functional")
    category: Literal[tuple(CATEGORIES)] | None = F("Verification category; the project's required categories must be covered (§ 11).", None)
    mandatory: bool = F("Mandatory requirements need evidence at release.", True)
    criteria: list[str | Criterion] = F("Acceptance criteria: text, or {id, text} so evidence can bind to a stable ID (§ 6).")
    depends_on: list[str] = F("Prerequisite requirement IDs.", [])
    refines: list[str] = F("Requirement IDs whose obligations this elaborates; refinement is co-obligation (REQ-08), so link across priority or phase with depends_on (§ 6).", [])
    conflicts_with: list[str] = F("Incompatible requirement IDs.", [])
    resolved_by: str | None = F("Active requirement resolving this requirement's conflicts.", None)

    @property
    def crit(self) -> list[str]:
        """Canonical criterion keys: the ID where declared, else the text."""
        return [c.id if isinstance(c, Criterion) else c for c in self.criteria]

    def ckey(self, name: str) -> str | None:
        """Canonical key for a criterion named by ID or text; None when unknown."""
        for c in self.criteria:
            if name in ((c.id, c.text) if isinstance(c, Criterion) else (c,)): return c.id if isinstance(c, Criterion) else c
        return None

class Risk(M):
    """Risk or tracked architectural exception (§ 7)."""
    id: str = ID
    target: str = F("System, component, capability or data model ID.")
    description: str = F("Human-readable description of the risk.", "")
    owner: str | None = F("Accountable role or approver (a reference; not validated) (§ 7).", None)
    treatment: Literal["mitigation", "acceptance", "avoidance", "transfer"] = F("Risk treatment.")
    mitigated_by: list[str] = F("Mitigating or remediation requirement IDs; need evidence at release.", [])
    residual_accepted: bool = F("Residual risk explicitly accepted.", False)
    transferred_to: str | None = F("Counterparty for 'transfer'.", None)
    waives: Literal["layer-violation", "dependency-cycle", "shared-data-ownership", "context-budget", "verification-category",
                    "domain-violation", "shared-storage", "layer-policy", "neutral-layer", "hidden-channel",
                    "DATA-03", "DATA-07", "DATA-08", "COMP-03", "COMP-05", "COMP-14", "COMP-06", "DOM-02", "DOM-03", "DOM-04", "REQ-01"] | None = F("Waived violation kind or invariant ID (below release).", None)
    expires: date | Literal["architecture", "verification", "release"] | None = F("Waiver expiry: ISO date or stage.", None)

class Evidence(M):
    """Verification result traceable to a requirement version (§ 8)."""
    id: str = ID
    requirement_id: str = F("Verified requirement ID.")
    requirement_version: str = F("Verified requirement version.")
    method: Literal["test", "proof", "model-check", "analysis", "inspection"] = F("Verification method.")
    passed: bool = F("Result.")
    provenance: str = F("Artifact or tool reference, e.g. 'pytest::test_x'.")
    run: str | None = F("Run ID; the record inherits the run's subject_revision, subject_version, artifacts, timestamp, verifier and environment unless it sets them itself (§ 8).", None)
    bounds: dict[str, int | str] | str | None = F("Bounds/scope; required for model-check.", None)
    subject_id: str | None = F("Verified subject ID; defaults to Requirement.target when omitted.", None)
    subject_revision: str | None = F("Subject version or immutable revision.", None)
    subject_version: str | None = F("Contract version when subject_revision is bound to an implementation revision.", None)
    artifacts: dict[str, Digest] = F("Repository-relative evidence file paths mapped to SHA-256 digests of exact bytes.", {})
    skipped: list[str] = F("Skipped check names/reasons; partial evidence cannot verify a requirement.", [])
    timestamp: datetime | date | None = F("Execution time.", None)
    verifier: str | None = F("Verifier or tool identity.", None)
    environment: str | None = F("Where the evidence was produced (host, OS or CI job), so local and remote runs can be told apart.", None)
    measurements: dict[str, float] = F("Measured metric values (e.g. {p95_ms: 121.4}) checked against criterion thresholds (EV-09).", {})
    criteria: list[str] = F("Requirement criteria this record covers, by criterion ID or exact text; empty covers the whole requirement unless system.evidence_policy.require_criteria (EV-08). All criteria must be covered by passing records to verify a requirement.", [])
    supersedes: str | None = F("Failed evidence ID this record supersedes.", None)
    supersession_reason: str | None = F("Required with supersedes.", None)

class Run(M):
    """Facts shared by the evidence records of one verification run; records name it with `run` and inherit what they leave unset (§ 8)."""
    id: str = ID
    subject_revision: str | None = F("Inherited by evidence: subject version or immutable revision.", None)
    subject_version: str | None = F("Inherited by evidence: contract version bound to subject_revision.", None)
    artifacts: dict[str, Digest] = F("Inherited by evidence: shared evidence file paths mapped to SHA-256 digests (e.g. the run log).", {})
    timestamp: datetime | date | None = F("Inherited by evidence: execution time.", None)
    verifier: str | None = F("Inherited by evidence: verifier or tool identity.", None)
    environment: str | None = F("Inherited by evidence: where the run executed.", None)

class SubjectBinding(M):
    """Reviewed contract/source binding; optional file checks establish artifact integrity."""
    version: str = VER
    revision: str = F("Reviewed source revision; distinct from contract version.")
    artifacts: dict[str, Digest] = Field(description="Repository-relative source files mapped to exact-byte SHA-256 digests.", min_length=1)

class VisualReference(M):
    """Reference artifact for a view or experience; only a normative one constrains presentation (§ 13)."""
    path: str = F("Repository-relative artifact path.")
    authority: Literal["illustrative", "normative"] = F("illustrative: guidance for agents, never a pass/fail criterion; normative: presentation must conform, as accepted by accepted_by.", "illustrative")
    version: str | None = F("Reference version; required when normative.", None)
    accepted_by: str | None = F("Role that accepts conformance to the reference; required when normative.", None)
    sha256: Digest | None = F("Optional SHA-256 of the artifact bytes (--check-artifacts).", None)
    consistent_with: list[str] = F("Requirement IDs the reference must not contradict; the reference stays illustrative and a review may reject it where it does (EXP-02 resolves the IDs).", [])

class View(M):
    """Presentation context (screen, page, CLI output, conversational turn), independent of any UI technology (§ 13)."""
    id: str = ID
    purpose: str = F("What the view is for.", "")
    content: list[str] = F("Information hierarchy and content obligations, most important first.", [])
    actions: list[str] = F("Triggers the view offers; an interaction leaving the view names one.", [])
    states: dict[str, str] = F("State name -> required handling (e.g. empty: explain why and offer a next step); scoped to this view and overriding state_sets.", {})
    state_sets: list[str] = F("Names of Spec.state_sets whose states this view includes.", [])
    references: list[VisualReference] = F("Visual references for this view.", [])

class Interaction(M):
    """Transition between views of an experience (§ 13)."""
    id: str = ID
    from_view: str | None = F("Source view ID; exactly one of from_view and from_entry. Source and target may be the same view for an action inside it.", None)
    from_entry: str | None = F("Source entry point declared in Experience.entries (notification, deep link, command); exactly one of from_view and from_entry.", None)
    to_view: str = F("Target view ID.")
    trigger: str = F("Action of the source view, or the event at the source entry, that starts the interaction.")
    preconditions: list[str] = F("Conditions that must hold.", [])
    preserves: list[str] = F("Context carried to the target view (e.g. time-range, filters).", [])
    outcome: str = F("Observable result; required (EXP-03).", "")
    invariants: list[str] = F("Conditions that hold throughout.", [])
    failure_modes: dict[str, str] = F("Failure mode -> state of the source or target view that handles it (EXP-04).", {})

class Scenario(M):
    """Verification scenario that exercises interactions and states of its experience; verified through an existing requirement (§ 13)."""
    id: str = ID
    requirement: str | None = F("Requirement ID carrying the verification obligation; shorthand for a one-element requirements.", None)
    requirements: list[str] = F("Requirement IDs whose Evidence verifies the scenario; all must pass (EXP-07).", [])
    interactions: list[str] = F("Interaction IDs exercised.", [])
    states: list[str] = F("'view.state' entries exercised.", [])
    kind: Literal["positive", "negative"] = F("negative: exercises failure modes, denial or boundary behavior.", "positive")

class Constraint(M):
    """Design constraint with the requirement that verifies it (§ 13)."""
    value: str = F("Standard or value, e.g. WCAG-2.2-AA.")
    requirement: str | None = F("Requirement ID that verifies the constraint (EXP-02, EXP-07).", None)

class Experience(M):
    """Optional user-facing workflow or goal; orthogonal to components, layers and domains (§ 13)."""
    id: str = ID
    description: str = F("Goal of the workflow.", "")
    critical: bool = F("Critical workflows need verification scenarios (EXP-05, EXP-07).", False)
    requirements: list[str] = F("Requirement IDs the experience realizes.", [])
    capabilities: list[str] = F("Capability IDs the experience realizes.", [])
    views: list[str] = F("IDs of the Spec.views taking part.", [])
    entries: dict[str, str] = F("Entry points that are not views: name -> description (notification, deep link, command, conversational trigger).", {})
    interactions: list[Interaction] = F("Transitions between its views.", [])
    constraints: dict[str, str | Constraint] = F("Named design constraints: a value, or a Constraint naming the requirement that verifies it.", {})
    exhaustive: bool = F("With critical: every realized requirement is the target of a scenario or listed in not_exercised (EXP-08).", False)
    not_exercised: dict[str, str] = F("Realized requirement ID -> reason it has no scenario (EXP-08).", {})
    references: list[VisualReference] = F("Visual references for the whole experience.", [])
    scenarios: list[Scenario] = F("Verification scenarios.", [])

class Spec(M):
    """System specification document (spec.md)."""
    system: SystemDef
    capabilities: list[Capability]
    components: list[Component]
    data_models: list[DataModel] = []
    requirements: list[Requirement] = []
    risks: list[Risk] = []
    evidence: list[Evidence] = []
    runs: list[Run] = F("Optional shared run records; evidence naming one with `run` inherits its unset fields on load (§ 8).", [])
    subject_bindings: dict[str, SubjectBinding] = F("Subject ID -> reviewed contract version, source revision and artifact hashes.", {})
    state_sets: dict[str, dict[str, str]] = F("Reusable view states: set name -> state name -> required handling; views include them with state_sets (§ 13).", {})
    views: list[View] = F("Optional experience views (§ 13).", [])
    experiences: list[Experience] = F("Optional experience specification (§ 13).", [])
    include: list[str] = F("Fragment files merged on load (globs relative to this file, no '..'); consumed on load, so a resolved spec has none (spec.md § 12).", [])

    @model_validator(mode="before")
    @classmethod
    def _inherit_run_fields(cls, data):
        """Evidence fills the fields it leaves out from its run, so every consumer sees complete records."""
        if isinstance(data, dict) and isinstance(data.get("runs"), list) and isinstance(data.get("evidence"), list):
            runs = {r["id"]: r for r in data["runs"] if isinstance(r, dict) and "id" in r}
            data = {**data, "evidence": [{**{k: v for k, v in runs[e["run"]].items() if k != "id" and k not in e}, **e} if isinstance(e, dict) and e.get("run") in runs else e for e in data["evidence"]]}
        return data

# A spec fragment holds any Spec section except `system` and `include`, so teams or agents can own separate files.
SpecFragment = create_model("SpecFragment", __base__=M, __doc__="Spec fragment merged into the root spec by `include` (spec.md § 12).",
                            **{k: (f.annotation | None, Field(None, description=f.description)) for k, f in Spec.model_fields.items() if k not in ("system", "include")})

_OPS = {"<": lambda a, b: a < b, "<=": lambda a, b: a <= b, ">": lambda a, b: a > b, ">=": lambda a, b: a >= b, "==": lambda a, b: a == b}

def _ver(v: str) -> tuple[int, ...] | None:
    try: return tuple(int(x) for x in v.split("."))
    except ValueError: return None

def _ver_ok(req: str | None, act: str) -> bool:
    if not req: return True
    r, a = _ver(req), _ver(act)
    return bool(r and a) and r[0] == a[0] and a[1:] >= r[1:]

def _import_cap(spec: Spec, ref: str) -> str | None:
    """Pinned version of an imported capability reference '<import>:<capability>', else None."""
    alias, _, cap = ref.partition(":")
    return next((i.capabilities.get(cap) for i in spec.system.imports if i.id == alias), None) if cap else None

def _resolve(spec: Spec, c: Component, ref: str) -> tuple[str | None, str | None]:
    k, _, v = ref.partition("@^")
    cap = next((x for x in spec.capabilities if x.id == k), None)
    ps = [p.id for p in spec.components if k in p.provides and p.id != c.id]
    if k in c.bindings: ps = [p for p in ps if p == c.bindings[k]]
    ver = cap.version if cap else _import_cap(spec, k)
    if ver is None or not _ver_ok(v, ver) or not ps: return None, f"unresolved capability '{ref}'"
    if len(ps) > 1: return None, f"ambiguous providers {ps} for '{ref}'; add a binding"
    return ps[0], None

def _via(c: Component) -> dict[str, str]:
    return {k.partition("@^")[0]: v.partition("@^")[0] for k, v in c.via.items()}

def resolve_capabilities(spec: Spec) -> dict[str, dict[str, str]]:
    return {c.id: {r.partition("@^")[0]: p for r in c.requires if (p := _resolve(spec, c, r)[0])} for c in spec.components}

def lineage_channels(spec: Spec) -> list[dict]:
    """How each cross-owner lineage edge (a data model derived from a model of another owner) is fed, from the resolved runtime dependencies (requires, not test_requires):
    `via` (a direct dependency between the owners mediated at runtime, with the mediating capability), `pull` (the derived model's owner reaches the source owner), `push` (the reverse),
    `mediated` (another component reaches both, e.g. a composition root; `mediated_by` lists them) or `none` (no path: a hidden channel such as a shared database, file drop or direct read)."""
    g, caps = resolve_capabilities(spec), {c.id: c for c in spec.components}
    models, out = {d.id: d for d in spec.data_models}, []
    def reach(a):
        seen, todo = set(), [a]
        while todo:
            for p in g.get(todo.pop(), {}).values():
                if p not in seen: seen.add(p); todo.append(p)
        return seen
    r = {c: reach(c) for c in caps}
    for d in sorted(spec.data_models, key=lambda x: x.id):
        for x in d.derived_from:
            if x not in models or (a := d.owner) == (b := models[x].owner) or a not in caps or b not in caps: continue
            row = {"model": d.id, "owner": a, "source": x, "source_owner": b}
            via = next(((m, cap) for m, n in ((a, b), (b, a)) for k, p in g[m].items() if p == n and (cap := _via(caps[m]).get(k))), None)
            if via: row |= {"channel": "via", "via": via[1]}
            elif b in r[a]: row["channel"] = "pull"
            elif a in r[b]: row["channel"] = "push"
            elif ms := sorted(c for c in caps if c not in (a, b) and {a, b} <= r[c]): row |= {"channel": "mediated", "mediated_by": ms}
            else: row["channel"] = "none"
            out.append(row)
    return out

def _cycles(g: dict[str, list[str]]) -> list[list[str]]:
    seen, stack, out = set(), [], []
    def visit(n):
        if n in stack: out.append(stack[stack.index(n):] + [n]); return
        if n in seen: return
        seen.add(n); stack.append(n)
        for m in g.get(n, []): visit(m)
        stack.pop()
    for n in g: visit(n)
    return out

def _superseded(spec: Spec) -> set[str]:
    return {e.supersedes for e in spec.evidence if e.passed and e.supersedes and e.supersession_reason}

def _applies(spec: Spec, r: Requirement) -> list[str]:
    """IDs of the entities a requirement's `applies_to` selects."""
    if not r.applies_to: return []
    k, own, comps = r.applies_to, _owner(spec), {c.id: c for c in spec.components}
    out = []
    for x in {"capability": spec.capabilities, "component": spec.components, "data_model": spec.data_models}[k.kind]:
        c = comps.get(own.get(x.id))
        if (k.has_interface is not None and bool(getattr(x, "interface", None)) != k.has_interface) or (k.domain is not None and (not c or c.domain != k.domain)) \
           or (k.layer is not None and (not c or c.layer != k.layer)) or (k.external is not None and bool(c and c.external) != k.external): continue
        out.append(x.id)
    return sorted(out)

def _evidence_state(spec: Spec) -> dict[tuple[str, str], tuple[bool, list[str], list[str]]]:
    """(requirement, version) -> (verified, failing criteria, uncovered criteria) from non-superseded evidence; a record without criteria covers the whole requirement.
    With `applies_to`, each selected entity is evaluated on the records naming it as subject; uncovered lists entities (or entity:criterion), and no selected entity means vacuously verified."""
    reqs, sup, recs = {(r.id, r.version): r for r in spec.requirements}, _superseded(spec), {}
    for e in spec.evidence:
        if e.id not in sup: recs.setdefault((e.requirement_id, e.requirement_version), []).append(e)
    good = lambda e: e.passed and not e.skipped
    def calc(r, es):
        crit, key = (r.crit, r.ckey) if r else ([], lambda c: c)
        failing = sorted({key(c) or c for e in es if not good(e) for c in (e.criteria or crit)})
        covered = {key(c) for e in es if good(e) for c in e.criteria}
        blanket = not spec.system.evidence_policy.require_criteria and any(good(e) and not e.criteria for e in es)
        uncovered = [] if blanket else [c for c in crit if c not in covered]
        return all(good(e) for e in es) and not uncovered, failing, uncovered
    out = {k: calc(reqs.get(k), es) for k, es in recs.items()}
    for k, r in reqs.items():
        if not r.applies_to: continue
        es, ok, failing, unc = recs.get(k, []), True, sorted({c for e in recs.get(k, []) if not good(e) for c in (e.criteria or r.crit)}), []
        for t in _applies(spec, r):
            mine = [e for e in es if (e.subject_id or r.target) == t]
            if not mine: ok = False; unc.append(t); continue
            res = calc(r, mine); ok &= res[0]; unc += [f"{t}:{c}" for c in res[2]]
        out[k] = (ok and all(good(e) for e in es), failing, unc)
    return out

def verified_requirements(spec: Spec) -> set[tuple[str, str]]:
    return {k for k, (ok, _, _) in _evidence_state(spec).items() if ok}

def evidence_report(spec: Spec) -> list[dict]:
    """Per active requirement version: verification state from the validator's own evaluation, for project policy to build on."""
    state, sup = _evidence_state(spec), _superseded(spec)
    out = []
    for r in spec.requirements:
        if r.status == "deprecated": continue
        es = [e for e in spec.evidence if (e.requirement_id, e.requirement_version) == (r.id, r.version) and e.id not in sup]
        ok, failing, uncovered = state.get((r.id, r.version), (False, [], list(r.crit)))
        good = [e for e in es if e.passed and not e.skipped]
        out.append({**({"applies_to": _applies(spec, r)} if r.applies_to else {}), "requirement": r.id, "version": r.version, "status": r.status, "priority": r.priority, "holder": r.holder,
                    "verified": ok, "failing": failing, "uncovered": uncovered, "records": [e.id for e in es],
                    "blanket": [e.id for e in es if not e.criteria], "skipped": [e.id for e in es if e.skipped],
                    "model_only": bool(good) and all(e.method in ("model-check", "proof") for e in good),
                    **({"measurements": {e.id: e.measurements for e in es if e.measurements}} if any(e.measurements for e in es) else {}),
                    "methods": sorted({e.method for e in es})})
    return out

def deferred_scope(spec: Spec, scope: list[str] | None = None) -> dict[str, list[str]]:
    """Deferred at release: active proposed requirements and those with a priority outside the release scope, the entities they target and risks only they mitigate."""
    scope = spec.system.release_scope if scope is None else scope
    reqs = [r for r in spec.requirements if r.status != "deprecated"]
    deferred = sorted(r.id for r in reqs if r.proposed or (scope and r.priority is not None and r.priority not in scope))
    if not deferred: return {"requirements": [], "entities": [], "risks": []}
    tgt = {r.target for r in reqs if r.id in deferred}
    ents = sorted(tgt | {c.id for c in spec.components if tgt & {*c.provides, *c.owns_data}} | {spec.system.id})
    risks = sorted(k.id for k in spec.risks if k.mitigated_by and set(k.mitigated_by) <= set(deferred))
    return {"requirements": deferred, "entities": ents, "risks": risks}

def _expired(k: Risk, stage: str, today: date | None) -> bool:
    return k.expires < (today or date.today()) if isinstance(k.expires, date) else STAGES.index(k.expires) < STAGES.index(stage)

def active_waivers(spec: Spec, stage: str = "release", today: date | None = None) -> list[Risk]:
    return [k for k in spec.risks if k.waives and k.treatment in ("mitigation", "acceptance") and k.mitigated_by and k.expires
            and stage != "release" and not _expired(k, stage, today)]

def _list(xs: str | list[str] | None) -> list[str]:
    return xs if isinstance(xs, list) else [xs] if xs else []

def validate_spec(spec: Spec, stage: str = "release", today: date | None = None, release_scope: list[str] | None = None) -> list[str]:
    E, resolved = [], resolve_capabilities(spec)
    def add(i, msg, *subj): E.append((STAGES.index(INVARIANTS[i][0]), f"[{i}] {msg}", {i, INVARIANTS[i][1]} - {None}, {*subj}))
    def need(i, lvl, groups):
        for kind, xs in groups:
            for x in xs:
                if STATUS.index(x.status) < STATUS.index(lvl): add(i, f"{kind} '{x.id}' status '{x.status}' below '{lvl}'")
    comps = {c.id: c for c in spec.components}
    caps = {c.id: c for c in spec.capabilities}
    reqs = {r.id: r for r in spec.requirements}
    active = {r.id: r for r in spec.requirements if r.status != "deprecated"}
    models = {d.id: d for d in spec.data_models}
    layers = {l: i for i, l in enumerate(spec.system.layer_ids)}
    doms = {d.id: d for d in spec.system.domains}
    evs = {e.id: e for e in spec.evidence}
    sid, sup, verified = spec.system.id, _superseded(spec), verified_requirements(spec)
    ok = {r.id for r in active.values() if (r.id, r.version) in verified}
    state = _evidence_state(spec)
    dfr = deferred_scope(spec, release_scope)
    dreq, dent = set(dfr["requirements"]), set(dfr["entities"])
    failed = {(e.requirement_id, e.requirement_version) for e in spec.evidence if not e.passed and e.id not in sup}
    targets = {"system": {sid}, "component": set(comps), "capability": set(caps), "data model": set(models)}
    required = {r.partition("@^")[0] for c in spec.components for r in c.requires}
    vers = {x.id: x.version for x in [spec.system, *spec.capabilities, *spec.components, *spec.data_models]}

    # inventory: identity and references
    for kind, xs in [("capability", spec.capabilities), ("component", spec.components), ("data model", spec.data_models),
                     ("requirement", spec.requirements), ("risk", spec.risks), ("evidence", spec.evidence), ("run", spec.runs), ("domain", spec.system.domains)]:
        for i, n in Counter(x.id for x in xs).items():
            if n > 1: add("REF-01", f"Duplicate {kind} id '{i}'")
    for kind, xs in [("Requirement", spec.requirements), ("Risk", spec.risks)]:
        for x in xs:
            m = [t for t, ids in targets.items() if x.target in ids]
            if len(m) != 1: add("REF-02", f"{kind} '{x.id}' has ambiguous target '{x.target}' (declared as {', '.join(m)}; target IDs share one namespace, rename one)" if m else f"{kind} '{x.id}' has unknown target '{x.target}'")
    for p in spec.system.exports or ():
        if p not in caps: add("REF-03", f"System exports unknown capability '{p}'")
    for c in spec.components:
        for p in c.provides:
            if p not in caps and _import_cap(spec, p) is None: add("REF-03", f"Component '{c.id}' provides unknown capability '{p}'")
        for d in c.owns_data:
            if d not in models: add("REF-04", f"Component '{c.id}' owns unknown data model '{d}'")
        for k in c.bindings:
            if k not in {r.partition("@^")[0] for r in c.requires}: add("REF-05", f"Component '{c.id}' binds capability '{k}' it does not require")
        for k, v in _via(c).items():
            if k == v or not {k, v} <= {r.partition("@^")[0] for r in c.requires}: add("REF-05", f"Component '{c.id}' via '{k}' -> '{v}' must map a required capability to another one")
    imps = {i.id for i in spec.system.imports}
    for i, n in Counter(i.id for i in spec.system.imports).items():
        if n > 1: add("IMP-01", f"Duplicate import id '{i}'")
    for c in spec.components:
        if c.realized_by and c.realized_by not in imps: add("IMP-01", f"Component '{c.id}' realized_by unknown import '{c.realized_by}'")
        for ref in [*c.provides, *(r.partition("@^")[0] for r in c.requires)]:
            if ":" in ref and ref not in caps and _import_cap(spec, ref) is None: add("IMP-01", f"Component '{c.id}' references '{ref}', which no import pins")
        for p in c.provides:
            if ":" in p and p not in caps and not c.external and _import_cap(spec, p) is not None: add("IMP-01", f"Component '{c.id}' provides imported capability '{p}' but is not external")
    for r in spec.requirements:
        for rel in ("depends_on", "refines", "conflicts_with", "resolved_by"):
            for x in _list(getattr(r, rel)):
                if ":" in x and rel in ("depends_on", "refines") and x.partition(":")[0] in imps and x.partition(":")[2]: continue
                if x not in reqs: add("REF-06", f"Requirement '{r.id}' {rel} unknown requirement '{x}'")
        if r.superseded_by and (r.status != "deprecated" or r.superseded_by not in active):
            add("REQ-09", f"Requirement '{r.id}' superseded_by '{r.superseded_by}' must name an active requirement and be set only on a deprecated one")
        if r.applies_to and (r.target != sid or (r.applies_to.has_interface is not None and r.applies_to.kind != "capability")):
            add("REQ-11", f"Requirement '{r.id}' applies_to needs a system target and has_interface only with kind capability")
        if dup := sorted(i for i, n in Counter(c.id for c in r.criteria if isinstance(c, Criterion)).items() if n > 1):
            add("REQ-10", f"Requirement '{r.id}' has duplicate criterion IDs {dup}")
    for e in spec.evidence:
        if e.run and e.run not in {x.id for x in spec.runs}: add("REF-15", f"Evidence '{e.id}' names unknown run '{e.run}'")
        if e.requirement_id not in reqs: add("REF-07", f"Evidence '{e.id}' references unknown requirement '{e.requirement_id}'")
        if e.criteria and e.requirement_id in reqs and (bad := [c for c in e.criteria if reqs[e.requirement_id].ckey(c) is None]):
            add("EV-06", f"Evidence '{e.id}' names criteria not in requirement '{e.requirement_id}': {bad}")
        if e.method == "model-check" and not e.bounds: add("EV-01", f"Evidence '{e.id}' model-check requires bounds")
        h = reqs[e.requirement_id].holder if e.requirement_id in reqs else None
        if h in spec.system.evidence_methods and e.method not in spec.system.evidence_methods[h]:
            add("EV-07", f"Evidence '{e.id}' method '{e.method}' is not allowed for holder '{h}' of '{e.requirement_id}'")
        if e.requirement_id in reqs and e.id not in sup:
            q = reqs[e.requirement_id]; cov = [c for c in q.criteria if isinstance(c, Criterion)] if not e.criteria else [c for c in q.criteria if isinstance(c, Criterion) and c.id in {q.ckey(x) for x in e.criteria}]
            th = [(c.id, c.threshold) for c in cov if c.threshold]
            met = {cid: t.metric in e.measurements and _OPS[t.op](e.measurements[t.metric], t.value) for cid, t in th}
            for cid, t in th:
                if t.metric not in e.measurements:
                    if e.passed: add("EV-09", f"Evidence '{e.id}' passes criterion '{cid}' of '{q.id}' without measuring '{t.metric}'")
                elif e.passed and not met[cid]: add("EV-09", f"Evidence '{e.id}' passed but {t.metric}={e.measurements[t.metric]:g} violates '{cid}' ({t.op} {t.value:g})")
            if th and not e.passed and all(met.values()) and len(cov) == len(th) == len(q.criteria): add("EV-09", f"Evidence '{e.id}' failed but every threshold of '{q.id}' is met by its measurements")
        if spec.system.evidence_policy.require_criteria and not e.criteria:
            add("EV-08", f"Evidence '{e.id}' names no criteria; the evidence policy requires them")
        if e.subject_id and not any(e.subject_id in ids for ids in targets.values()): add("REF-08", f"Evidence '{e.id}' has unknown subject '{e.subject_id}'")
        if e.supersedes:
            o = evs.get(e.supersedes)
            if not o or o.passed or o.requirement_id != e.requirement_id or not e.passed:
                add("EV-02", f"Evidence '{e.id}' must be passing and supersede a failed record of the same requirement")
            if not e.supersession_reason: add("EV-03", f"Evidence '{e.id}' supersedes without supersession_reason")
    for k in spec.risks:
        for m in k.mitigated_by:
            if m not in reqs: add("REF-09", f"Risk '{k.id}' references unknown requirement '{m}'")
        if k.waives and (k.treatment not in ("mitigation", "acceptance") or not k.mitigated_by or not k.expires):
            add("RISK-01", f"Risk '{k.id}' waiver requires mitigation or acceptance, mitigated_by and expires")
        elif k.waives and _expired(k, stage, today):
            add("RISK-02", f"Risk '{k.id}' waiver expired ({k.expires})")
    for dm in spec.data_models:
        if dm.owner not in comps: add("REF-10", f"DataModel '{dm.id}' has unknown owner '{dm.owner}'")
        if dm.external_source and dm.external_source not in spec.system.external_sources:
            add("DATA-01", f"DataModel '{dm.id}' has untracked external data source '{dm.external_source}'")
        for x in dm.derived_from:
            if x not in models: add("REF-11", f"DataModel '{dm.id}' derives from unknown data model '{x}'")
        if dm.declassified_by and dm.declassified_by not in reqs:
            add("REF-12", f"DataModel '{dm.id}' declassified_by unknown requirement '{dm.declassified_by}'")
    for cap in spec.capabilities:
        for xs in (cap.interface.request, cap.interface.response) if cap.interface else ():
            for x in _list(xs):
                if x not in models: add("REF-13", f"Capability '{cap.id}' interface references unknown data model '{x}'")
    for subj, binding in spec.subject_bindings.items():
        if sum(subj in ids for ids in targets.values()) != 1 or not binding.revision.strip():
            add("REF-14", f"Subject binding '{subj}' requires an existing unambiguous subject and source revision")
    for dm in spec.data_models:
        if (dm.classification == "unknown" or dm.classification_review) and dm.classification_review not in active:
            add("DATA-06", f"DataModel '{dm.id}' requires an active classification_review requirement")

    # discovery: capability contracts
    need("STAT-01", "specified", [("Capability", spec.capabilities)])
    for cap in spec.capabilities:
        if not ((cap.preconditions or cap.postconditions) and cap.invariants and cap.failure_modes):
            add("CAP-01", f"Capability '{cap.id}' has incomplete contract clauses")

    # architecture: composition, data, interfaces, budgets
    need("STAT-02", "specified", [("Component", spec.components)])
    b = spec.system.context_budget
    for c in spec.components:
        if not c.provides: add("COMP-01", f"Component '{c.id}' must provide at least one capability")
        if c.external:
            if bad := [f for f in ("layer", "domain", "requires", "test_requires", "test_paths", "fakes", "realized_by") if getattr(c, f)]: add("COMP-11", f"External component '{c.id}' declares {', '.join(bad)}")
            continue
        if layers and c.layer not in layers: add("COMP-02", f"Component '{c.id}' has undeclared layer '{c.layer}'")
        if (doms or c.domain) and c.domain not in doms: add("DOM-01", f"Component '{c.id}' has undeclared domain '{c.domain}'")
        for f in ("provides", "requires", "owns_data"):
            n = c.context_budget.get(f"max_{f}", getattr(b, f"max_{f}"))
            if len(getattr(c, f)) > n: add("COMP-03", f"Component '{c.id}' exceeds context budget: {f} > {n}", c.id)
        for ref in c.test_requires:
            if err := _resolve(spec, c, ref)[1]: add("COMP-04", f"Component '{c.id}' has test_requires {err}")
        for ref in c.requires:
            k = ref.partition("@^")[0]
            if c.status != "deprecated" and k in caps and caps[k].status == "deprecated":
                add("COMP-07", f"Component '{c.id}' requires deprecated capability '{k}'")
            p, err = _resolve(spec, c, ref)
            if err: add("COMP-04", f"Component '{c.id}' has {err}")
            elif c.layer in layers and comps[p].layer in layers and layers[c.layer] > layers[comps[p].layer]:
                add("COMP-05", f"Component '{c.id}' has layer violation depending on '{p}'", c.id, p)
            elif c.layer in layers and comps[p].layer in layers and k not in _via(c) and not comps[p].external:
                i, j, pol = layers[c.layer], layers[comps[p].layer], spec.system.layer_policy
                if j > i + 1 and pol.skip == "deny": add("COMP-14", f"Component '{c.id}' ({c.layer}) depends on '{p}' ({comps[p].layer}), skipping {', '.join(spec.system.layer_ids[i + 1:j])}", c.id, p)
                if j == i and pol.same_layer == "deny": add("COMP-14", f"Component '{c.id}' depends on '{p}' in the same layer '{c.layer}'", c.id, p)
            if not err and c.domain in doms and comps[p].domain in doms and comps[p].domain not in {c.domain, *doms[c.domain].uses}:
                add("DOM-02", f"Component '{c.id}' in domain '{c.domain}' depends on '{p}' in undeclared domain '{comps[p].domain}'", c.id, p)
    for cy in _cycles({k: list(v.values()) for k, v in resolved.items()}):
        add("COMP-06", f"Dependency cycle: {' -> '.join(cy)}", *cy)
    dom_of = lambda cid: comps[cid].domain if cid in comps and not comps[cid].external and comps[cid].domain in doms else None
    for c in spec.components:
        if c.external or not (l := spec.system.layer(c.layer)) or not l.domain_neutral or c.domain not in doms: continue
        for k, p in sorted(resolved.get(c.id, {}).items()):
            if dom_of(p) not in (None, c.domain): add("DOM-04", f"Component '{c.id}' in domain-neutral layer '{c.layer}' requires '{k}' from '{p}' of domain '{dom_of(p)}'", c.id, p)
        for d in c.owns_data:
            for x in models[d].derived_from if d in models else ():
                if x in models and dom_of(models[x].owner) not in (None, c.domain):
                    add("DOM-04", f"Component '{c.id}' in domain-neutral layer '{c.layer}' owns '{d}', derived from '{x}' of domain '{dom_of(models[x].owner)}'", c.id, d)
    for d in spec.system.domains:
        for u in d.uses:
            if u not in doms: add("DOM-01", f"Domain '{d.id}' uses undeclared domain '{u}'")
    for cy in _cycles({d.id: [u for u in d.uses if u in doms] for d in spec.system.domains}):
        add("DOM-03", f"Domain cycle: {' -> '.join(cy)}", *(c.id for c in spec.components if c.domain in cy))
    for dm in spec.data_models:
        if dm.classification == "unknown": add("DATA-05", f"DataModel '{dm.id}' classification is unknown")
        if dm.owner in comps and dm.id not in comps[dm.owner].owns_data:
            add("DATA-02", f"DataModel '{dm.id}' owner '{dm.owner}' does not list it in owns_data")
        for c in spec.components:
            if dm.id in c.owns_data and c.id != dm.owner:
                add("DATA-03", f"DataModel '{dm.id}' is also claimed by '{c.id}'", dm.id, c.id, dm.owner)
        for x in dm.derived_from:
            if x in models and dm.classification in RANK and models[x].classification in RANK and dm.declassified_by not in active and RANK[dm.classification] < RANK[models[x].classification]:
                add("DATA-04", f"DataModel '{dm.id}' violates classification propagation from '{x}'")
    if spec.system.lineage_channel == "required":
        for x in lineage_channels(spec):
            if x["channel"] == "none": add("DATA-08", f"DataModel '{x['model']}' of '{x['owner']}' derives from '{x['source']}' of '{x['source_owner']}' with no dependency path between them (hidden channel)", x["model"], x["owner"], x["source_owner"])
    for f in ("namespace", "storage_role"):
        for v in sorted({getattr(d, f) for d in spec.data_models} - {None}):
            ds = [d for d in spec.data_models if getattr(d, f) == v]
            for d in ds[1:]:
                if d.owner != ds[0].owner: add("DATA-07", f"Data models '{ds[0].id}' ({ds[0].owner}) and '{d.id}' ({d.owner}) share {f} '{v}'", ds[0].id, d.id, ds[0].owner, d.owner)
    for cap in spec.capabilities:
        if not cap.defined_by:
            if cap.contract_paths: add("CAP-05", f"Capability '{cap.id}' declares contract_paths without defined_by")
            continue
        d = comps.get(cap.defined_by)
        if not d or d.external or cap.id not in {r.partition("@^")[0] for r in d.requires}: add("CAP-05", f"Capability '{cap.id}' defined_by '{cap.defined_by}' must name an internal component that requires it"); continue
        for p in spec.components:
            if cap.id in p.provides and d.layer in layers and p.layer in layers and layers[d.layer] > layers[p.layer]:
                add("CAP-05", f"Capability '{cap.id}' defined_by '{d.id}' (layer {d.layer}) sits below its provider '{p.id}' (layer {p.layer})")
    for cap in spec.capabilities:
        if cap.id in required and not cap.interface: add("CAP-02", f"Capability '{cap.id}' is required cross-component but has no interface")
        if cap.interface and (not cap.interface.operation.strip() or cap.interface.idempotent is None or not cap.interface.auth.strip() or set(cap.interface.errors) != set(cap.failure_modes)):
            add("CAP-03", f"Capability '{cap.id}' interface must define operation, idempotent, auth and map errors to failure_modes")

    # verification: requirements
    need("STAT-03", "specified", [("Requirement", active.values())])
    targeted = {r.target for r in active.values()}
    for cap in spec.capabilities:
        if cap.status != "deprecated" and cap.id not in targeted: add("CAP-04", f"Capability '{cap.id}' has no associated requirements")
    missing = [c for c in spec.system.verification_categories or CATEGORIES if c not in {r.category for r in active.values()}]
    if missing: add("REQ-01", f"Missing verification categories: {missing}", sid)
    for cy in _cycles({r.id: [*r.depends_on, *r.refines] for r in spec.requirements}):
        add("REQ-02", f"Requirement cycle: {' -> '.join(cy)}")
    for r in active.values():
        if r.category and (r.kind == "non-functional") != (r.category in CATEGORIES[5:]):
            add("REQ-07", f"Requirement '{r.id}' kind '{r.kind}' does not match category '{r.category}'")
        for x in r.conflicts_with:
            if x in active and r.resolved_by not in active and active[x].resolved_by not in active:
                add("REQ-03", f"Requirement '{r.id}' has unresolved conflict with '{x}'")

    for e in spec.evidence:
        if e.id in sup or e.method != "test": continue
        subj = e.subject_id or (reqs[e.requirement_id].target if e.requirement_id in reqs else None)
        owners = {c.id for c in spec.components if subj == c.id or subj in c.provides} | ({models[subj].owner} if subj in models else set())
        for c in spec.components:
            if c.id in owners and c.test_paths and not _under_tests(e.provenance, c.test_paths):
                add("COMP-08", f"Evidence '{e.id}' provenance '{e.provenance}' is outside test_paths of component '{c.id}'", c.id)

    for c in spec.components:
        if not c.test_paths: continue
        need_caps = {r.partition("@^")[0] for r in c.requires}
        if c.test_scope == "unit":
            for k in sorted(need_caps - set(c.fakes)): add("COMP-09", f"Component '{c.id}' has no fake for required capability '{k}'", c.id)
        for k, p in c.fakes.items():
            if k not in need_caps: add("COMP-09", f"Component '{c.id}' declares a fake for '{k}', which it does not require", c.id)
            elif not _under_tests(p, c.test_paths): add("COMP-09", f"Component '{c.id}' fake '{p}' for '{k}' is outside test_paths", c.id)

    evs = {e.id: e for e in spec.evidence}
    for c in spec.components:
        if not (fa := c.formal_assessment): continue
        if fa.applies and not fa.indicators: add("COMP-12", f"Component '{c.id}' formal_assessment applies but names no indicators", c.id)
        if not fa.applies and not fa.rationale.strip(): add("COMP-12", f"Component '{c.id}' formal_assessment does not apply but gives no rationale", c.id)
        if fa.risk and not (k := next((k for k in spec.risks if k.id == fa.risk), None)): add("COMP-12", f"Component '{c.id}' formal_assessment cites unknown risk '{fa.risk}'", c.id)
        elif fa.risk and not (k.treatment == "acceptance" and k.residual_accepted and k.target in {c.id, *c.provides}): add("COMP-12", f"Component '{c.id}' formal_assessment risk '{fa.risk}' must target the component or its capability with treatment acceptance and residual_accepted", c.id)
        for i in fa.evidence:
            if i not in evs: add("COMP-12", f"Component '{c.id}' formal_assessment cites unknown evidence '{i}'", c.id)
            elif evs[i].method not in ("model-check", "proof"): add("COMP-12", f"Component '{c.id}' formal_assessment cites '{i}' with method '{evs[i].method}', not model-check or proof", c.id)

    # experiences (optional; vacuous when none are declared)
    views, sets = {v.id: v for v in spec.views}, spec.state_sets
    vstates = lambda v: {**{k: h for n in v.state_sets for k, h in sets.get(n, {}).items()}, **v.states}
    scr = lambda sc: [*([sc.requirement] if sc.requirement else []), *sc.requirements]
    for kind, xs in [("view", spec.views), ("experience", spec.experiences)]:
        for i, n in Counter(x.id for x in xs).items():
            if n > 1: add("EXP-01", f"Duplicate {kind} id '{i}'")
    refs = [(f"View '{v.id}'", v.references) for v in spec.views] + [(f"Experience '{x.id}'", x.references) for x in spec.experiences]
    for who, rs in refs:
        for r in rs:
            if r.authority == "normative" and not (r.version and r.accepted_by):
                add("EXP-06", f"{who} normative reference '{r.path}' requires version and accepted_by")
            for q in r.consistent_with:
                if q not in reqs: add("EXP-02", f"{who} reference '{r.path}' is consistent_with unknown requirement '{q}'")
    for v in spec.views:
        for n in v.state_sets:
            if n not in sets: add("EXP-02", f"View '{v.id}' uses unknown state set '{n}'")
        for name, handling in v.states.items():
            if not handling.strip(): add("EXP-04", f"View '{v.id}' state '{name}' states no handling")
    for n, st in sets.items():
        for name, handling in st.items():
            if not handling.strip(): add("EXP-04", f"State set '{n}' state '{name}' states no handling")
    for x in spec.experiences:
        for kind, xs in [("interaction", x.interactions), ("scenario", x.scenarios)]:
            for i, n in Counter(y.id for y in xs).items():
                if n > 1: add("EXP-01", f"Experience '{x.id}' has duplicate {kind} id '{i}'")
        for r in x.requirements:
            if r not in reqs: add("EXP-02", f"Experience '{x.id}' realizes unknown requirement '{r}'")
        for c in x.capabilities:
            if c not in caps and _import_cap(spec, c) is None: add("EXP-02", f"Experience '{x.id}' realizes unknown capability '{c}'")
        for v in x.views:
            if v not in views: add("EXP-02", f"Experience '{x.id}' uses unknown view '{v}'")
        for name, c in x.constraints.items():
            if isinstance(c, Constraint) and c.requirement and c.requirement not in reqs:
                add("EXP-02", f"Experience '{x.id}' constraint '{name}' names unknown requirement '{c.requirement}'")
        own, acts = {v for v in x.views if v in views}, {i.id: i for i in x.interactions}
        for i in x.interactions:
            who = f"Interaction '{x.id}.{i.id}'"
            if (i.from_view is None) == (i.from_entry is None): add("EXP-02", f"{who} needs exactly one of from_view and from_entry")
            if i.from_view is not None and i.from_view not in own: add("EXP-02", f"{who} from_view '{i.from_view}' is not a view of the experience")
            if i.from_entry is not None and i.from_entry not in x.entries: add("EXP-02", f"{who} from_entry '{i.from_entry}' is not an entry of the experience")
            if i.to_view not in own: add("EXP-02", f"{who} to_view '{i.to_view}' is not a view of the experience")
            ends = [views[v] for v in (i.from_view, i.to_view) if v in own]
            if not i.outcome.strip() or (i.from_view in own and i.trigger not in views[i.from_view].actions):
                add("EXP-03", f"{who} needs an observable outcome and, from a view, a trigger that view offers")
            for fm, st in i.failure_modes.items():
                if not any(st in vstates(v) for v in ends): add("EXP-04", f"{who} failure mode '{fm}' maps to '{st}', which is not a state of its views")
        for sc in x.scenarios:
            if not scr(sc): add("EXP-02", f"Scenario '{x.id}.{sc.id}' needs at least one requirement")
            for r in scr(sc):
                if r not in reqs: add("EXP-02", f"Scenario '{x.id}.{sc.id}' verifies through unknown requirement '{r}'")
            for a in sc.interactions:
                if a not in acts: add("EXP-02", f"Scenario '{x.id}.{sc.id}' exercises unknown interaction '{a}'")
            for st in sc.states:
                v, _, name = st.partition(".")
                if v not in own or name not in vstates(views[v]): add("EXP-02", f"Scenario '{x.id}.{sc.id}' exercises unknown view state '{st}'")
        if x.critical:
            done = {a for sc in x.scenarios for a in sc.interactions}
            neg = {a for sc in x.scenarios if sc.kind == "negative" for a in sc.interactions}
            gaps = [i.id for i in x.interactions if i.id not in done or (i.failure_modes and i.id not in neg)]
            if gaps or not x.scenarios: add("EXP-05", f"Critical experience '{x.id}' lacks positive/negative scenarios for interactions {gaps or 'at all'}")
            for sc in x.scenarios:
                for r in scr(sc):
                    if r in reqs and r not in ok and r not in dreq: add("EXP-07", f"Scenario '{x.id}.{sc.id}' requirement '{r}' is not verified")
            for name, c in x.constraints.items():
                if isinstance(c, Constraint) and c.requirement in reqs and c.requirement not in ok and c.requirement not in dreq:
                    add("EXP-07", f"Experience '{x.id}' constraint '{name}' requirement '{c.requirement}' is not verified")
            if x.exhaustive:
                exercised = {r for sc in x.scenarios for r in scr(sc)}
                for r in x.requirements:
                    if r not in exercised and not x.not_exercised.get(r, "").strip():
                        add("EXP-08", f"Exhaustive critical experience '{x.id}' requirement '{r}' is exercised by no scenario and has no not_exercised reason")
                for r in x.not_exercised:
                    if r not in x.requirements: add("EXP-08", f"Experience '{x.id}' not_exercised names '{r}', which it does not realize")
            for i in x.interactions:
                ends = {v for v in (i.from_view, i.to_view) if v}
                negs = [sc for sc in x.scenarios if sc.kind == "negative" and i.id in sc.interactions]
                hit = {st for sc in negs for st in sc.states}
                for fm, st in i.failure_modes.items():
                    if negs and not {f"{v}.{st}" for v in ends} & hit:
                        add("EXP-11", f"Interaction '{x.id}.{i.id}' failure mode '{fm}' ({st}) is reached by no negative scenario of that interaction")
            for sc in x.scenarios:
                if sc.kind == "negative" and len(sc.interactions) != 1:
                    add("EXP-12", f"Negative scenario '{x.id}.{sc.id}' must exercise exactly one interaction")
                ends = {v for a in sc.interactions if a in acts for v in (acts[a].from_view, acts[a].to_view) if v}
                for st in sc.states:
                    if ends and st.partition(".")[0] not in ends:
                        add("EXP-12", f"Scenario '{x.id}.{sc.id}' state '{st}' is not on a view its interactions connect")
    full = {v for x in spec.experiences if x.critical and x.exhaustive for v in x.views if v in views}
    triggered = {(i.from_view, i.trigger) for x in spec.experiences for i in x.interactions if i.from_view}
    reached = {st for x in spec.experiences for sc in x.scenarios for st in sc.states}
    for v in sorted(full):
        for t in views[v].actions:
            if (v, t) not in triggered: add("EXP-09", f"View '{v}' action '{t}' triggers no interaction")
        for name in views[v].states:
            if f"{v}.{name}" not in reached: add("EXP-10", f"View '{v}' state '{name}' is reached by no scenario")

    # release: status, evidence, risk disposition, no waivers
    need("STAT-04", "verified", [("System", [spec.system] if spec.system.id not in dent else []), ("Capability", [x for x in spec.capabilities if x.id not in dent]),
                                 ("Component", [x for x in spec.components if x.id not in dent])])
    need("STAT-04", "verified", [("Requirement", [r for r in active.values() if r.id not in dreq])])
    for e in spec.evidence:
        if e.id not in sup:
            subj = e.subject_id or (reqs[e.requirement_id].target if e.requirement_id in reqs else None)
            binding = spec.subject_bindings.get(subj)
            matched = (binding and e.subject_version == binding.version == vers.get(subj) and e.subject_revision == binding.revision
                       if binding or e.subject_version is not None else e.subject_revision == vers.get(subj))
            if not (e.subject_revision and e.timestamp and e.verifier) or (subj in vers and not matched):
                add("EV-04", f"Evidence '{e.id}' requires timestamp, verifier and matching subject version/source binding for '{subj}'")
            if e.skipped: add("EV-05", f"Evidence '{e.id}' has skipped checks: {e.skipped}")
    mitig = {m for k in spec.risks for m in k.mitigated_by}
    oblig = {r.id for r in active.values() if r.mandatory} | {d.declassified_by for d in spec.data_models} | {r.resolved_by for r in active.values()}
    kids: dict[str, list[str]] = {}
    for r in active.values():
        for p in r.refines: kids.setdefault(p, []).append(r.id)
    while new := {k for p in oblig for k in kids.get(p, [])} - oblig: oblig |= new
    for r in active.values():
        _, failing, uncovered = state.get((r.id, r.version), (False, [], []))
        part = lambda cs: f" for {'entities' if r.applies_to else 'criteria'} {cs}" if cs and (r.applies_to or set(cs) != set(r.crit)) else ""
        if r.id in dreq: continue
        if r.id in oblig and (r.id, r.version) in failed: add("REQ-04", f"Requirement '{r.id}@{r.version}' has unresolved failing evidence{part(failing)}")
        elif r.id in oblig and r.id not in ok: add("REQ-05", f"Requirement '{r.id}@{r.version}' missing valid verification evidence{part(uncovered)}")
        if r.id in oblig | mitig:
            for k in kids.get(r.id, []):
                if k not in ok: add("REQ-08", f"Requirement '{r.id}' is refined by unverified requirement '{k}'")
            for d in r.depends_on:
                if d in reqs and d not in ok: add("REQ-06", f"Requirement '{r.id}' depends on unverified requirement '{d}'")
    for k in sorted({k for c in spec.components for k in c.fakes}):
        if not any(r.category == "contract" and r.target == k and r.id in ok for r in active.values()):
            add("COMP-10", f"Capability '{k}' is faked by {sorted(c.id for c in spec.components if k in c.fakes)} but has no verified contract requirement", k)
    for cid in formal_assessment_gaps(spec)["no_evidence"]:
        add("COMP-13", f"Component '{cid}' is assessed as needing formal verification but has no passing model-check or proof evidence and no accepted risk named by formal_assessment.risk", cid)
    for k in spec.risks:
        if k.treatment in ("mitigation", "avoidance") and not k.mitigated_by: add("RISK-03", f"Risk '{k.id}' has no mitigating requirements")
        for m in k.mitigated_by:
            if m in reqs and m not in ok and m not in dreq: add("RISK-04", f"Risk '{k.id}' has unverified mitigation '{m}'")
        if k.treatment == "avoidance" and k.residual_accepted: add("RISK-05", f"Risk '{k.id}' is avoided and must not carry residual risk")
        if k.treatment == "transfer" and not k.transferred_to: add("RISK-06", f"Risk '{k.id}' requires transferred_to")
        if k.treatment in ("acceptance", "transfer") and not k.residual_accepted: add("RISK-07", f"Risk '{k.id}' requires residual_accepted")
        if k.waives: add("RISK-08", f"Risk '{k.id}' waives '{k.waives}'; no waivers permitted at release")

    s, ws = STAGES.index(stage), active_waivers(spec, stage, today)
    return [m for st, m, w, sub in E if st <= s and not (len(w) > 1 and any(k.waives in w and k.target in sub | {sid} for k in ws))]

def _breaking(errs: list[str], old: str, new: str) -> list[str]:
    o, n = _ver(old), _ver(new)
    return errs + ([f"[COMPAT-08] Breaking change requires major version bump ({old} -> {new})"] if errs and (not o or not n or n[0] <= o[0]) else [])

def check_compatibility(old: Capability, new: Capability) -> list[str]:
    return _breaking([f"[{i}] {msg}: {sorted(diff)}" for diff, i, msg in [
        (set(new.preconditions) - set(old.preconditions), "COMPAT-01", "Strengthened preconditions"),
        (set(old.postconditions) - set(new.postconditions), "COMPAT-02", "Removed postconditions"),
        (set(old.invariants) - set(new.invariants), "COMPAT-03", "Removed invariants"),
        (set(new.failure_modes) - set(old.failure_modes), "COMPAT-04", "Added failure modes"),
    ] if diff], old.version, new.version)

def check_data_compatibility(old: DataModel, new: DataModel) -> list[str]:
    errs = [f"[{i}] {msg}: {sorted(diff)}" for diff, i, msg in [
        (set(old.fields) - set(new.fields), "COMPAT-05", "Removed fields"),
        ({f for f, t in old.fields.items() if new.fields.get(f, t) != t}, "COMPAT-06", "Changed field types"),
    ] if diff]
    if old.classification != new.classification: errs.append(f"[COMPAT-07] Changed classification ({old.classification} -> {new.classification})")
    return _breaking(errs, old.version, new.version)

OBLIGATION = ("target", "statement", "kind", "category", "mandatory", "criteria", "applies_to")

def requirement_changes(old: Spec, new: Spec) -> list[str]:
    """Requirements whose obligation changed under the same version, so evidence for that version would silently cover changed intent."""
    reqs = {(r.id, r.version): r for r in new.requirements}
    diff = lambda a, b: [f for f in OBLIGATION if a.model_dump()[f] != b.model_dump()[f]]
    return [f"[COMPAT-10] Requirement '{r.id}@{r.version}': changed {', '.join(d)} without a version bump" for r in old.requirements if (r.id, r.version) in reqs and (d := diff(r, reqs[(r.id, r.version)]))]

def compare_specs(old: Spec, new: Spec) -> list[str]:
    caps, dms = {c.id: c for c in new.capabilities}, {d.id: d for d in new.data_models}
    at = lambda e, x: e.replace("] ", f"] {x}: ", 1)
    return [at(e, f"Capability '{c.id}'") for c in old.capabilities for e in (
        check_compatibility(c, caps[c.id]) if c.id in caps else [] if c.status == "deprecated" else ["[COMPAT-09] removed without deprecation"])] + [
        at(e, f"DataModel '{d.id}'") for d in old.data_models for e in (
            check_data_compatibility(d, dms[d.id]) if d.id in dms else ["[COMPAT-05] removed data model"])] + requirement_changes(old, new)

def cross_domain_dependencies(spec: Spec) -> list[tuple[str, str, str]]:
    """(consumer, capability, provider) for resolved runtime dependencies (requires) between internal components of different declared domains."""
    comps, doms = {c.id: c for c in spec.components}, {d.id for d in spec.system.domains}
    dom = lambda cid: comps[cid].domain if cid in comps and not comps[cid].external and comps[cid].domain in doms else None
    return [(c, k, p) for c, ks in resolve_capabilities(spec).items() for k, p in sorted(ks.items()) if dom(c) and dom(p) and dom(c) != dom(p)]

def architecture_changes(old: Spec, new: Spec) -> list[str]:
    """Architecture changes since `old`, so existing coupling is tolerated and new coupling is decided explicitly: added Domain.uses entries, components that changed layer or domain,
    new cross-domain dependencies and new waivers of architecture invariants."""
    od, out = {d.id: d for d in old.system.domains}, []
    out += [f"domain '{d.id}' now uses '{u}'" for d in new.system.domains for u in d.uses if u not in (od[d.id].uses if d.id in od else [])]
    oc = {c.id: c for c in old.components}
    out += [f"component '{c.id}' moved from {f} '{getattr(oc[c.id], f)}' to '{getattr(c, f)}'" for c in new.components if c.id in oc for f in ("layer", "domain") if getattr(oc[c.id], f) != getattr(c, f)]
    dom = {c.id: c.domain for c in new.components}
    seen = {(c, k) for c, k, _ in cross_domain_dependencies(old)}
    out += [f"new cross-domain dependency '{c}' -> '{k}' of '{p}' ({dom[c]} -> {dom[p]})" for c, k, p in cross_domain_dependencies(new) if (c, k) not in seen]
    arch = {x for i, (st, w, _) in INVARIANTS.items() if st == "architecture" and w for x in (i, w)}
    ow = {(k.id, k.waives) for k in old.risks}
    out += [f"new waiver '{k.id}' ({k.waives}) on '{k.target}'" for k in new.risks if k.waives in arch and (k.id, k.waives) not in ow]
    return [f"architecture: {x}" for x in out]

def load_revision(spec_path: str | Path, rev: str) -> Spec:
    """The spec file as of git revision `rev`, with the include fragments of its directory at that revision (`git archive`, read-only, nothing checked out)."""
    p = Path(spec_path).resolve()
    git = lambda d, *x: subprocess.run(["git", "-C", str(d), *x], capture_output=True, timeout=60, check=False)
    top, prefix = (git(p.parent, "rev-parse", f).stdout.decode().strip() for f in ("--show-toplevel", "--show-prefix"))
    tar = git(top or p.parent, "archive", "--format=tar", f"{rev}:{prefix}" if prefix else rev)  # from the top level: in a subdirectory git archive keeps only that subdirectory's paths
    if tar.returncode: raise OSError(f"cannot read revision '{rev}' of {p.parent}: {tar.stderr.decode().strip()}")
    with tempfile.TemporaryDirectory() as t:
        tarfile.open(fileobj=io.BytesIO(tar.stdout)).extractall(t, filter="data")
        return load_spec(Path(t) / p.name)

def context_slice(spec: Spec, cid: str) -> dict:
    c = next(x for x in spec.components if x.id == cid)
    capids = set(c.provides) | {r.partition("@^")[0] for r in c.requires}
    caps = [x for x in spec.capabilities if x.id in capids]
    dms = set(c.owns_data) | {x for cap in caps if cap.interface for xs in (cap.interface.request, cap.interface.response) for x in _list(xs)}
    ids = {spec.system.id, cid, *capids, *dms}
    return Spec(system=spec.system, components=[c], capabilities=caps, data_models=[d for d in spec.data_models if d.id in dms],
                requirements=[r for r in spec.requirements if r.target in ids], risks=[k for k in spec.risks if k.target in ids],
                subject_bindings={k: v for k, v in spec.subject_bindings.items() if k in ids}
                ).model_dump(mode="json", exclude_defaults=True)

def diagram(spec: Spec, kind: str = "components") -> str:
    """Mermaid flowchart (DIAGRAMS); components and runtime render top-to-bottom, the tree-shaped hierarchy and risks left-to-right so siblings stack vertically (#158). Nodes are sorted by ID so output is independent of fragment layout."""
    if kind not in ("components", "runtime"): return _overview_diagram(spec, kind)
    spec = spec.model_copy(update={k: sorted(getattr(spec, k), key=lambda x: x.id) for k in ("capabilities", "components", "data_models")})
    return _runtime_diagram(spec) if kind == "runtime" else _component_diagram(spec)

DIAGRAMS = {"components": "layers, domains, components, dependencies, data (default)", "hierarchy": "system, domain, component, capability and data model with requirement counts",
            "risks": "risk, target, mitigating requirements", "runtime": "flow across domains, components and externals, edges labelled with interface.operation"}

def _runtime_diagram(spec: Spec) -> str:
    """Flow: internal components inside the system boundary, boxed by domain; externals outside. Edges carry the capability's interface.operation (else its ID),
    wrapped at spaces and slashes; parallel edges merge. Edges point caller -> provider (the requires direction); async ones are dashed. A via dependency is drawn
    through the mediator's provider and the mediating requirement gets no edge of its own. Exception, a mediated feed: a via dependency on an interface with
    publish: true is drawn provider -> mediator -> consumer. No layers or data."""
    mid = lambda s, k="c": k + "_" + "".join(c if c.isalnum() else "_" for c in s)
    def wrap(t, w=28):
        out = [""]
        for x in re.split(r"(?=[ /])", t):
            if out[-1] and len(out[-1] + x) > w: out.append(x.lstrip())
            else: out[-1] += x
        return "<br>".join(out)
    itf = {x.id: x.interface for x in spec.capabilities if x.interface}
    doms, sid = [d.id for d in spec.system.domains], spec.system.id
    box = lambda g, ind: [f'{ind}{mid(c.id)}["{c.id}"]' for c in spec.components if not c.external and (c.domain if c.domain in doms else None) == g]
    out = ["graph TB", f'  subgraph {mid(sid, "s")}["{sid}"]']
    for g in doms:
        if b := box(g, "      "): out += [f'    subgraph {mid(g, "g")}["{g}"]', *b, "    end"]
    out += box(None, "    ") + ["  end"] + [f'  {mid(c.id)}{{{{"{c.id}"}}}}' for c in spec.components if c.external]
    edges, resolved = {}, resolve_capabilities(spec)
    for c in spec.components:
        r = resolved.get(c.id, {})
        for k, p in sorted(r.items()):
            if k in _via(c).values(): continue
            m, asyn = r.get(_via(c).get(k)), k in itf and itf[k].mode == "async"
            hops = [c.id, m, p] if m else [c.id, p]
            if m and k in itf and itf[k].publish: hops.reverse()
            for a, b in zip(hops, hops[1:]): edges.setdefault((a, b, "-.->" if asyn else "-->"), {})[wrap(itf[k].operation) if k in itf and itf[k].operation else k] = None
    return "\n".join(out + [f'  {mid(a)} {arrow}|"{"<br>".join(ls)}"| {mid(b)}' for (a, b, arrow), ls in edges.items()])

def _active(spec: Spec) -> list[Requirement]:
    return [r for r in spec.requirements if r.status != "deprecated"]

def _owner(spec: Spec) -> dict[str, str]:
    """Requirement target -> owning component (a capability's provider, a data model's owner); the system and unowned targets map to themselves."""
    o = {x.id: x.id for x in [spec.system, *spec.components]}
    o |= {k: c.id for c in spec.components for k in c.provides}
    return o | {d.id: d.owner for d in spec.data_models if d.owner in o}

def _overview_diagram(spec: Spec, kind: str) -> str:
    mid = lambda k, s: k + "_" + "".join(c if c.isalnum() else "_" for c in s)
    n, own, out = Counter(r.target for r in _active(spec)), _owner(spec), ["graph LR"]
    roll = Counter(own.get(r.target, r.target) for r in _active(spec))
    if kind == "risks":
        reqs = {r.id for r in _active(spec)}
        for k in sorted(spec.risks, key=lambda x: x.id):
            out += [f'  {mid("k", k.id)}["{k.id}<br>{k.treatment}"] -->|target| {mid("t", k.target)}["{k.target}"]']
            out += [f'  {mid("k", k.id)} -.->|mitigated_by| {mid("r", r)}["{r}"]' for r in k.mitigated_by if r in reqs]
        return "\n".join(out)
    node = lambda p, i: f'{mid(p, i)}["{i}<br>{n[i]} req"]'
    sid, doms = spec.system.id, {d.id for d in spec.system.domains}
    out += [f"  {node('s', sid)}"] + [f"  {node('g', d)}\n  {mid('s', sid)} --> {mid('g', d)}" for d in sorted(doms)]
    if any(c.external for c in spec.components): out += [f'  {mid("g", "external")}(["external"])', f'  {mid("s", sid)} --> {mid("g", "external")}']
    prov = {}
    for c in sorted(spec.components, key=lambda x: x.id):
        up = mid("g", "external") if c.external else mid("g", c.domain) if c.domain in doms else mid("s", sid)
        out += [f'  {mid("c", c.id)}["{c.id}<br>{roll[c.id]} req incl. capabilities and data"]', f"  {up} --> {mid('c', c.id)}"]
        prov |= {k: c.id for k in c.provides}
    for x in sorted(spec.capabilities, key=lambda x: x.id): out += [f"  {node('a', x.id)}", f"  {mid('c', prov[x.id]) if x.id in prov else mid('s', sid)} --> {mid('a', x.id)}"]
    for d in sorted(spec.data_models, key=lambda x: x.id): out += [f"  {node('d', d.id)}", f"  {mid('c', d.owner) if d.owner in {c.id for c in spec.components} else mid('s', sid)} --> {mid('d', d.id)}"]
    out += ["  classDef cap fill:#cce5ff,stroke:#36c", "  classDef data fill:#f5f5f5,stroke:#999", "  classDef ext fill:#fff3cd,stroke:#c90"]
    out += [f"  class {','.join(xs)} {k}" for k, xs in [("cap", [mid("a", x.id) for x in spec.capabilities]), ("data", [mid("d", x.id) for x in spec.data_models]),
                                                       ("ext", [mid("c", c.id) for c in spec.components if c.external])] if xs]
    return "\n".join(out)

_md = lambda x: str(x).replace("|", "\\|").replace("\n", "<br>")  # GitHub splits table cells on '|' even inside code spans

def _tokens(s: str) -> list[str]:
    """Words of an ID or term: camelCase, snake_case, kebab-case and spaces split alike."""
    return re.findall(r"[a-z0-9]+", re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", s).lower())

def _uses_term(term: str, ident: str) -> bool:
    t, i = _tokens(term), _tokens(ident)
    return bool(t) and any(i[k:k + len(t)] == t for k in range(len(i) - len(t) + 1))

def import_specs(spec: Spec, spec_file: str | Path | None) -> dict[str, Spec]:
    """Imported specs that load from their `path` (relative to the spec file), by import ID; others are skipped."""
    out = {}
    for i in spec.system.imports if spec_file else ():
        try: out[i.id] = load_spec(Path(spec_file).parent / i.path)
        except (OSError, yaml.YAMLError, ValidationError, IncludeError): pass
    return out

BOOKKEEPING = {"id", "status", "state", "version", "revision", "etag", "createdat", "createdby", "updatedat", "updatedby", "modifiedat", "modifiedby", "deletedat"}

def duplicates_report(spec: Spec, others: dict[str, Spec] | None = None, ignore: list[str] = (), root: str | Path | None = None) -> dict:
    """Review aid, not an invariant: `terms` defined twice within a domain (compared normalized); `concepts`, data models of different domains (or of `others`, label -> Spec, e.g. imported specs) with
    the same normalized name, an ID sharing a glossary term, or substantially overlapping normalized field names (at least 1 and half of the smaller model's, not counting references to
    another model's key (`<model>_id`, or with `root` its `.mdl` `@key` fields) and bookkeeping fields: `BOOKKEEPING`, and fields in more than half of the models when there are at least 4), and no lineage between them;
    `unread_schemas`, models whose `.mdl` schema could not be read under `root` (their keys fall back to `<model>_id`);
    `term_ownership`, data models and capabilities whose ID uses a term of another domain's glossary (not of their own) and that a component outside that domain owns or provides;
    `rules`, requirement criteria and statements and capability contract clauses with near-identical normalized text (token overlap >= 0.8, at least 3 words) in different domains and no refines/depends_on link.
    `ignore` globs on model, capability and requirement IDs (qualified 'label:id' for other specs) keep known copies out."""
    specs, lab = {"": spec, **(others or {})}, lambda l, x: f"{l}:{x}" if l else x
    ign = lambda *ids: any(fnmatch.fnmatch(i, g) for i in ids for g in ignore)
    def dom(sp, cid): return next((c.domain for c in sp.components if c.id == cid and not c.external), None)
    terms = {(d.id, t) for d in spec.system.domains for t in {_norm(t): t for t in reversed(d.terms)}.values()}  # a term defined twice counts once
    out = {"terms": [], "concepts": [], "term_ownership": [], "rules": [], "unread_schemas": []}
    for d in spec.system.domains:
        by = {}
        for t in d.terms: by.setdefault(_norm(t), []).append(t)
        out["terms"] += [{"domain": d.id, "terms": ts} for ts in by.values() if len(ts) > 1]
    ms, linked = [], set()
    for l, sp in specs.items():
        up = {d.id: set(d.derived_from) for d in sp.data_models}
        for d in sp.data_models:
            seen, todo = set(), list(up.get(d.id, ()))
            while todo:
                if (x := todo.pop()) not in seen: seen.add(x); todo += up.get(x, ())
            linked |= {(l, d.id, x) for x in seen} | {(l, x, d.id) for x in seen}
            ms.append((l, d, dom(sp, d.owner)))
    read = {l: schema_keys(sp, root) for l, sp in specs.items()} if root else {}
    keys = {_norm(d.id) + "id" for _, d, _ in ms} | {k for ks, _ in read.values() for v in ks.values() for k in v}
    out["unread_schemas"] = [f"{lab(l, m)}: {why}" for l, (_, bad) in read.items() for m, why in bad.items()]
    freq = Counter(f for _, d, _ in ms for f in {_norm(f) for f in d.fields})
    noise = keys | BOOKKEEPING | ({f for f, n in freq.items() if n * 2 > len(ms)} if len(ms) >= 4 else set())
    content = lambda d: {_norm(f) for f in d.fields} - noise
    for i, (l1, a, d1) in enumerate(ms):
        for l2, b, d2 in ms[i + 1:]:
            if (l1 == l2 and (d1 is None or d2 is None or d1 == d2 or (l1, a.id, b.id) in linked)) or ign(lab(l1, a.id), lab(l2, b.id)): continue
            ca, cb = content(a), content(b); shared = sorted(ca & cb)
            common = sorted({t for _, t in terms if _uses_term(t, a.id) and _uses_term(t, b.id)})
            if _norm(a.id) == _norm(b.id) or common or len(shared) >= max(1, -(-min(len(ca), len(cb)) // 2)):
                out["concepts"].append({"models": [lab(l1, a.id), lab(l2, b.id)], "domains": [lab(l1, d1 or "-"), lab(l2, d2 or "-")], "same_name": _norm(a.id) == _norm(b.id), "terms": common, "shared_fields": shared})
    prov = {k: c.id for c in spec.components for k in c.provides}
    for kind, xs, own in (("data model", spec.data_models, lambda x: x.owner), ("capability", spec.capabilities, lambda x: prov.get(x.id))):
        for x in sorted(xs, key=lambda x: x.id):
            mine = dom(spec, own(x))
            for td, t in sorted(terms):
                if td != mine and _uses_term(t, x.id) and not any(_uses_term(u, x.id) and ud == mine for ud, u in terms) and not ign(x.id):
                    out["term_ownership"].append({"element": x.id, "kind": kind, "domain": mine, "term": t, "term_domain": td})
    owner, rules = _owner(spec), []
    for r in _active(spec):
        for txt in [*([r.statement] if r.statement else []), *(c.text if isinstance(c, Criterion) else c for c in r.criteria)]: rules.append((r.id, dom(spec, owner.get(r.target)), txt, {r.id, *r.refines, *r.depends_on}))
    for cap in spec.capabilities:
        for k in ("preconditions", "postconditions", "invariants"):
            rules += [(f"{cap.id} {k[:-1]}", dom(spec, prov.get(cap.id)), t, {cap.id}) for t in getattr(cap, k)]
    for i, (a, da, ta, la) in enumerate(rules):
        for b, db, tb, lb in rules[i + 1:]:
            wa, wb = set(_tokens(ta)), set(_tokens(tb))
            if da and db and da != db and not (la & lb) and min(len(wa), len(wb)) >= 3 and len(wa & wb) / len(wa | wb) >= 0.8 and not ign(a.split()[0], b.split()[0]):
                out["rules"].append({"rules": [a, b], "domains": [da, db], "texts": [ta, tb]})
    return out

def _group(pairs) -> dict:
    """(key, value) pairs -> {key: [values]} in first-seen order."""
    out = {}
    for k, v in pairs: out.setdefault(k, []).append(v)
    return out

def architecture_report(spec: Spec, root: str | Path | None = None) -> dict:
    """Onboarding and refresh summary from resolved runtime dependencies (requires; test_requires excluded): per domain its components, outbound and inbound cross-domain dependencies
    by capability and `uses` entries no dependency needs (`stale_uses`); per layer its components and the dependencies skipping layers (also counted per component, `skips`);
    integration hubs (components required from more than one other domain, or owning data derived from more than one other domain), most dependent domains first, with the capabilities
    each domain uses, whether the hub's domain owns data (none: a technical kernel) and the foreign glossary terms in IDs it owns or provides; runtime-mediated (via) dependencies;
    cross-owner lineage with its channel (lineage_channels); with `root`, counts of the drift check's results."""
    comps, doms, lids = {c.id: c for c in spec.components}, {d.id: d for d in spec.system.domains}, spec.system.layer_ids
    res, models = resolve_capabilities(spec), {d.id: d for d in spec.data_models}
    dom = lambda cid: comps[cid].domain if cid in comps and not comps[cid].external and comps[cid].domain in doms else None
    edges = [(c, k, p) for c, ks in res.items() for k, p in sorted(ks.items())]
    cross = [(c, k, p) for c, k, p in edges if dom(c) and dom(p) and dom(c) != dom(p)]
    out = {"domains": [{"domain": d, "components": sorted(c for c in comps if dom(c) == d),
                        "outbound": [{"component": c, "capability": k, "provider": p, "domain": dom(p)} for c, k, p in cross if dom(c) == d],
                        "inbound": [{"component": c, "capability": k, "provider": p, "domain": dom(c)} for c, k, p in cross if dom(p) == d],
                        "stale_uses": [u for u in doms[d].uses if not any(dom(c) == d and dom(p) == u for c, _, p in cross)]} for d in doms]}
    li = {l: i for i, l in enumerate(lids)}
    lay = lambda cid: comps[cid].layer if cid in comps and not comps[cid].external and comps[cid].layer in li else None
    skips = [{"component": c, "capability": k, "provider": p, "skipped": lids[li[lay(c)] + 1:li[lay(p)]]} for c, k, p in edges if lay(c) and lay(p) and li[lay(p)] > li[lay(c)] + 1 and k not in _via(comps[c])]
    out["layers"] = [{"layer": l, "components": sorted(c for c in comps if lay(c) == l), "skipping": [x for x in skips if lay(x["component"]) == l]} for l in lids]
    out["skips"] = dict(sorted(Counter(x["component"] for x in skips).items()))
    terms = duplicates_report(spec)["term_ownership"]
    prov = {k: c.id for c in spec.components for k in c.provides}
    hubs = []
    for h in comps:
        if not dom(h): continue
        users = {}
        for c, k, p in cross:
            if p == h: users.setdefault(dom(c), set()).add(k)
        data = sorted({dom(models[x].owner) for d in comps[h].owns_data if d in models for x in models[d].derived_from if x in models} - {None, dom(h)})
        if len(users) > 1 or len(data) > 1:
            hubs.append({"component": h, "domain": dom(h), "dependent_domains": {d: sorted(ks) for d, ks in sorted(users.items())}, "data_from": data,
                         "domain_data": sorted(m.id for m in spec.data_models if dom(m.owner) == dom(h)),
                         "foreign_terms": sorted({f"{t['term']} ({t['term_domain']})" for t in terms if (models[t["element"]].owner if t["kind"] == "data model" else prov.get(t["element"])) == h})})
    out["hubs"] = sorted(hubs, key=lambda x: (-len(x["dependent_domains"]), x["component"]))
    out["via"] = [{"component": c, "capability": k, "via": _via(comps[c])[k], "provider": p} for c, k, p in edges if k in _via(comps[c])]
    out["lineage"] = lineage_channels(spec)
    if root is not None:
        d = check_drift(spec, root)
        kind = lambda e: "forbidden" if "forbidden in layer" in e else "undeclared" if "without a required capability" in e or "use a fake" in e else "other"
        out["drift"] = {**{k: sum(kind(e) == k for e in d["errors"]) for k in ("undeclared", "forbidden", "other")}, "unchecked": len(d["unchecked"])}
    return out

def report_data(spec: Spec, kind: str, others: dict[str, Spec] | None = None, ignore: list[str] = (), root: str | Path | None = None) -> dict | list:
    """Data behind `report`: risks as row objects, coverage as {dimension: {component: {column: count, "Total": n}, "Total": {...}}}; single-valued dimensions after the first are left out; duplicates as duplicates_report."""
    if kind == "duplicates": return duplicates_report(spec, others, ignore, root)
    if kind == "architecture": return architecture_report(spec, root)
    if kind == "risks": return [{"risk": k.id, "target": k.target, "treatment": k.treatment, "mitigated_by": sorted(k.mitigated_by), "residual": "accepted" if k.residual_accepted else None, "transferred_to": k.transferred_to} for k in sorted(spec.risks, key=lambda x: x.id)]
    reqs, out, own = _active(spec), {}, _owner(spec)
    for title, key, cols in [("category", lambda r: r.category or "-", [*CATEGORIES, "-"]), ("priority", lambda r: r.priority or "-", sorted({r.priority or "-" for r in reqs})),
                             ("mandatory", lambda r: "mandatory" if r.mandatory else "optional", ["mandatory", "optional"])]:
        cnt = Counter((own.get(r.target, r.target), key(r)) for r in reqs); used = [c for c in cols if any(k[1] == c for k in cnt)]
        if len(used) < 2 and out: continue
        row = lambda t: {**{c: cnt[t, c] for c in used if cnt[t, c]}, "Total": sum(cnt[t, c] for c in used)}
        out[title] = {**{t: row(t) for t in sorted({own.get(r.target, r.target) for r in reqs})}, "Total": {**{c: v for c in used if (v := sum(n for (_, c2), n in cnt.items() if c2 == c))}, "Total": sum(cnt.values())}}
    return out

def report(spec: Spec, kind: str, others: dict[str, Spec] | None = None, ignore: list[str] = (), root: str | Path | None = None) -> str:
    """Markdown tables: risks (target, treatment, mitigations, transfer), coverage (active requirements per owning component, capabilities and data models rolled up to their provider or owner, by category, priority and mandatory, each under a heading; with totals) or duplicates (one section per kind)."""
    cell = lambda xs: ", ".join(map(str, xs)) or "-"
    d = report_data(spec, kind, others, ignore, root)
    if kind == "architecture":
        dep = lambda xs, f: _join(f"{x['component']} → {x['capability']} → {x['provider']} ({x['domain']})" for x in xs if f(x))
        secs = [("Domains", ["Domain", "Components", "Outbound", "Inbound", "Unused uses"], [[x["domain"], cell(x["components"]), dep(x["outbound"], bool), dep(x["inbound"], bool), cell(x["stale_uses"])] for x in d["domains"]]),
                ("Layers", ["Layer", "Components", "Skipping dependencies"], [[x["layer"], cell(x["components"]), _join(f"{c} → {p}: {', '.join(ks)} (skips {', '.join(sk)})" for (c, p, sk), ks in _group(((s["component"], s["provider"], tuple(s["skipped"])), s["capability"]) for s in x["skipping"]).items())] for x in d["layers"]]),
                ("Integration hubs", ["Component", "Domain", "Dependent domains", "Data from", "Domain data", "Foreign terms"], [[x["component"], x["domain"], _join(f"{k}: {', '.join(v)}" for k, v in x["dependent_domains"].items()), cell(x["data_from"]), cell(x["domain_data"]) if x["domain_data"] else "none (technical kernel)", cell(x["foreign_terms"])] for x in d["hubs"]]),
                ("Runtime-mediated (via)", ["Component", "Capability", "Via", "Provider"], [[x["component"], x["capability"], x["via"], x["provider"]] for x in d["via"]]),
                ("Lineage", ["Model", "Owner", "Source", "Source owner", "Channel"], [[x["model"], x["owner"], x["source"], x["source_owner"], x["channel"] + (f" {x['via']}" if x.get("via") else f" by {', '.join(x['mediated_by'])}" if x.get("mediated_by") else "")] for x in d["lineage"]])]
        if "drift" in d: secs.append(("Drift", ["Result", "Count"], [[k, str(v)] for k, v in d["drift"].items()]))
        return "\n\n".join(f"### {t}\n\n" + (_table(h, rows) if rows else "none") for t, h, rows in secs)
    if kind == "duplicates":
        why = lambda x: ", ".join(filter(None, ["same name" if x["same_name"] else "", x["terms"] and "term " + "/".join(x["terms"]), x["shared_fields"] and f"{len(x['shared_fields'])} shared field{'s' * (len(x['shared_fields']) > 1)}"]))
        secs = [("Terms defined twice", ["Domain", "Terms"], [[x["domain"], cell(x["terms"])] for x in d["terms"]]),
                ("Possible duplicate authority", ["Models", "Domains", "Why", "Shared fields"], [[cell(x["models"]), cell(x["domains"]), why(x), cell(x["shared_fields"])] for x in d["concepts"]]),
                ("Terms used outside their domain", ["Element", "Kind", "Domain", "Term", "Term domain"], [[x["element"], x["kind"], x["domain"], x["term"], x["term_domain"]] for x in d["term_ownership"]]),
                ("Possible duplicate rules", ["Rules", "Domains", "Texts"], [[cell(x["rules"]), cell(x["domains"]), _join(x["texts"])] for x in d["rules"]])]
        note = "" if not d["unread_schemas"] else f"\n\nnote: {len(d['unread_schemas'])} schema{'s' * (len(d['unread_schemas']) > 1)} not read, so references to their keys may count as shared fields (check --root): {_join(d['unread_schemas'])}"
        return "\n\n".join(f"### {t}\n\n" + (_table(h, rows) if rows else "none") + (note if t == "Possible duplicate authority" else "") for t, h, rows in secs)
    if kind == "risks":
        rows = ["| " + " | ".join(_md(v) for v in (k['risk'], k['target'], k['treatment'], cell(k['mitigated_by']), k['residual'] or '-', k['transferred_to'] or '-')) + " |" for k in d]
        return "\n".join(["| Risk | Target | Treatment | Mitigated by | Residual | Transferred to |", "|---|---|---|---|---|---|", *rows])
    out = []
    for title, t in d.items():
        cols = [c for c in t["Total"] if c != "Total"]
        out += [f"### By {title}", "", f"| Component | {' | '.join(cols)} | Total |", "|---" * (len(cols) + 2) + "|"]
        out += [f"| {'**Total**' if n == 'Total' else n} | {' | '.join(str(r.get(c) or '') for c in cols)} | {r['Total']} |" for n, r in [*((n, r) for n, r in t.items() if n != "Total"), ("Total", t["Total"])]]
        out.append("")
    return "\n".join(out).rstrip()

def _table(head: list[str], rows: list[list]) -> str:
    return "\n".join([f"| {' | '.join(head)} |", "|---" * len(head) + "|", *("| " + " | ".join(_md(c) if c not in (None, "", []) else "-" for c in row) + " |" for row in rows)])

def _join(xs) -> str: return "; ".join(map(str, xs))

def render_block(spec: Spec, kind: str, root: str | Path | None = None, spec_file: str | Path | None = None) -> str:
    """Markdown for one `<!-- system-spec: KIND -->` block: components, capabilities, contracts, data-models, layers, domains, requirements, evidence, status, evidence-summary, risks, `report:risks|coverage|duplicates|architecture` (architecture with drift counts when `root` is given), `diagram:<kind>` (Mermaid)."""
    by = lambda xs: sorted(xs, key=lambda x: x.id)
    ev = {r.id: [e for e in spec.evidence if e.requirement_id == r.id] for r in spec.requirements}
    cell = lambda xs: ", ".join(map(str, xs))
    if kind == "components": return _table(["Component", "Version", "Status", "Layer", "Domain", "Provides", "Requires", "Test requires", "Owns data", "Source paths"], [[c.id, c.version, c.status, c.layer, c.domain, cell(c.provides), cell(c.requires), cell(c.test_requires), cell(c.owns_data), cell(c.source_paths)] for c in by(spec.components)])
    if kind == "capabilities": return _table(["Capability", "Version", "Status", "Provider", "Operation", "Mode", "Auth", "Description"], [[c.id, c.version, c.status, cell(p.id for p in by(spec.components) if c.id in p.provides), c.interface and c.interface.operation, c.interface and c.interface.mode, c.interface and c.interface.auth, c.description] for c in by(spec.capabilities)])
    if kind == "contracts": return _table(["Capability", "Preconditions", "Postconditions", "Invariants", "Failure modes"], [[c.id, _join(c.preconditions), _join(c.postconditions), _join(c.invariants), _join(f"{m} → {c.interface.errors[m]}" if c.interface and m in c.interface.errors else m for m in c.failure_modes)] for c in by(spec.capabilities)])
    if kind == "data-models": return _table(["Data model", "Version", "Owner", "Classification", "Fields", "Derived from", "Schema"], [[d.id, d.version, d.owner, d.classification, ", ".join(f"{k}: {v}" for k, v in d.fields.items()), cell(d.derived_from), d.schema_path] for d in by(spec.data_models)])
    sel = lambda a: "every " + a.kind.replace("_", " ") + (f" ({', '.join(f'{k}={v}' for k, v in a.model_dump(exclude={'kind'}, exclude_none=True).items())})" if a.model_dump(exclude={"kind"}, exclude_none=True) else "")
    if kind == "requirements": return _table(["Requirement", "Version", "Status", "Target", "Applies to", "Category", "Priority", "Statement", "Criteria", "Evidence"], [[q.id, q.version, q.status + (" (proposed)" if q.proposed else ""), q.target, q.applies_to and sel(q.applies_to), q.category, q.priority, q.statement, _join(f"{c.id}: {c.text}" if isinstance(c, Criterion) else c for c in q.criteria), ", ".join(e.id for e in ev[q.id])] for q in by(spec.requirements)])
    own = lambda f, v: [c for c in spec.components if not c.external and getattr(c, f) == v]
    if kind == "layers":  # Description and Forbids columns only when some layer declares them, so plain-name layers render as before
        ls = list(map(spec.system.layer, spec.system.layer_ids)); extra = [(h, f) for h, f in (("Description", lambda l: l.description), ("Forbids", lambda l: cell(l.forbids))) if any(f(l) for l in ls)]
        return _table(["Layer", *(h for h, _ in extra), "Components", "Source paths"], [[l.id, *(f(l) for _, f in extra), cell(c.id for c in own("layer", l.id)), cell(p for c in own("layer", l.id) for p in c.source_paths)] for l in ls])
    if kind == "domains":  # the Terms column (the glossary) only when a domain declares terms
        g = any(d.terms for d in spec.system.domains)
        return _table(["Domain", "Description", "Uses", "Components", *(["Terms"] if g else [])], [[d.id, d.description, cell(d.uses), cell(c.id for c in own("domain", d.id)), *([_join(f"{t}: {v}" for t, v in d.terms.items())] if g else [])] for d in spec.system.domains])
    if kind == "evidence": return _table(["Evidence", "Requirement", "Subject", "Criteria", "Method", "Provenance", "Run", "Verifier", "Result"], [[e.id, f"{e.requirement_id}@{e.requirement_version}", e.subject_id, ", ".join(e.criteria), e.method, e.provenance, e.run, e.verifier, "passed" if e.passed else "failed"] for e in by(spec.evidence)])
    if kind == "status":
        act, ok = _active(spec), verified_requirements(spec)
        open_ = [q.id for q in by(act) if (q.id, q.version) not in ok]
        return _table(["Metric", "Value"], [["Components / capabilities / data models", f"{len(spec.components)} / {len(spec.capabilities)} / {len(spec.data_models)}"], ["Requirements verified", f"{len(act) - len(open_)} of {len(act)}"],
                                          ["Open requirements", ", ".join(open_)], ["Evidence records (passed)", f"{len(spec.evidence)} ({sum(e.passed for e in spec.evidence)})"], ["Runs", len(spec.runs)],
                                          ["Risks (with waivers)", f"{len(spec.risks)} ({sum(bool(k.waives) for k in spec.risks)})"], ["Bound subjects", ", ".join(sorted(spec.subject_bindings))]]
                                          + ([["Acceptance", f"{(a := acceptance_report(spec, root, spec_file))['stage']} accepted by {a['accepted_by']} on {a['accepted_on']} at {a['revision']}" + (f" ({a['scope']})" if a.get("scope") else "")],
                                              [f"Passes --stage {a['stage']}", "yes" if a["passes"] else "no"], ["Acceptance current", ("yes" if a["code_checked"] else "yes (code not checked)") if not a["stale"] else "no: " + "; ".join(a["stable"])]] if spec.system.acceptance else []))
    if kind == "evidence-summary": return _table(["Requirement", "Evidence", "Passed", "Failed"], [[q.id, len(ev[q.id]), sum(e.passed for e in ev[q.id]), sum(not e.passed for e in ev[q.id])] for q in by(spec.requirements)])
    if kind == "risks": return _table(["Risk", "Target", "Description", "Owner", "Treatment", "Mitigated by", "Residual", "Transferred to", "Waives"], [[k.id, k.target, k.description, k.owner, k.treatment, cell(k.mitigated_by), "accepted" if k.residual_accepted else None, k.transferred_to, k.waives and f"{k.waives}" + (f" until {k.expires}" if k.expires else "")] for k in by(spec.risks)])
    k, _, name = kind.partition(":")
    if k == "report" and name in ("risks", "coverage", "duplicates", "architecture"): return report(spec, name, import_specs(spec, spec_file) if name == "duplicates" else None, root=root if name == "architecture" else root or (spec_file and Path(spec_file).parent) if name == "duplicates" else None)
    if k == "diagram" and name in DIAGRAMS: return f"```mermaid\n{diagram(spec, name)}\n```"
    raise ValueError(f"unknown block kind '{kind}'")

_OPEN, _CLOSE, _FENCE = re.compile(r"\s*<!-- system-spec: (\S+?)(?: spec=(\S+?))? -->\s*"), re.compile(r"\s*<!-- /system-spec -->\s*"), re.compile(r" {0,3}(`{3,}|~{3,})(.*)")

def _rewrite_blocks(text: str, render) -> str:
    """Replace the content of each block whose markers stand alone on their lines (outside fenced code, so inline mentions and examples are plain text); `render(kind, spec_path)` gives the new content. Raises ValueError naming the line for an unclosed block, a marker inside a block or a stray closing marker, so a damaged marker can never swallow the text after it."""
    lines, out, i, fence = text.splitlines(keepends=True), [], 0, None
    while i < len(lines):
        l = lines[i]; s = l.rstrip("\r\n")
        if m := _FENCE.fullmatch(s):
            if fence is None: fence = (m[1][0], len(m[1]))
            elif m[1][0] == fence[0] and len(m[1]) >= fence[1] and not m[2].strip(): fence = None
            out.append(l); i += 1; continue
        if fence is None and (m := _OPEN.fullmatch(s)):
            j = i + 1
            while j < len(lines) and not _CLOSE.fullmatch(lines[j].rstrip("\r\n")):
                if _OPEN.fullmatch(lines[j].rstrip("\r\n")): raise ValueError(f"line {j + 1}: opening marker inside the block opened at line {i + 1}; is its closing marker missing?")
                j += 1
            if j == len(lines): raise ValueError(f"line {i + 1}: block '{m[1]}' has no closing marker")
            nl = "\r\n" if l.endswith("\r\n") else "\n"
            out += [l, render(m[1], m[2]).replace("\n", nl) + nl, lines[j]]; i = j + 1; continue
        if fence is None and _CLOSE.fullmatch(s): raise ValueError(f"line {i + 1}: closing marker without an opening marker")
        out.append(l); i += 1
    return "".join(out)

def render_docs(spec: Spec, files: list[str | Path], check: bool = False, root: str | Path | None = None, spec_file: str | Path | None = None) -> list[str]:
    """Regenerate the marker-delimited blocks (`<!-- system-spec: KIND [spec=PATH] -->` … `<!-- /system-spec -->`, each marker alone on its line and outside fenced code) in Markdown files, leaving other text alone; idempotent.
    A block with `spec=PATH` (relative to the Markdown file) renders from that spec, loaded and structurally validated once per run; others render from `spec`. With check, write nothing and report files that would change.
    With `root` (a git checkout) the `status` block's acceptance rows run the same git check as validation, so a stale acceptance shows there (naming the stale components and `spec`, without commit hashes or counts, which a squash merge would change); without it they say the code was not checked."""
    errors, loaded = [], {}
    def pick(f: Path, rel: str | None) -> Spec:
        if not rel: return spec
        p = (f.parent / rel).resolve()
        if p not in loaded:
            try: other = load_spec(p)
            except (OSError, yaml.YAMLError, ValidationError, IncludeError) as e: raise ValueError(f"cannot load spec '{rel}': {e}") from e
            if bad := validate_spec(other, "inventory"): raise ValueError(f"spec '{rel}' is invalid: {bad[0]}")
            loaded[p] = other
        return loaded[p]
    for f in map(Path, files):
        try:
            old = f.read_bytes().decode("utf-8")  # bytes: keep CRLF files CRLF
            new = _rewrite_blocks(old, lambda kind, rel: render_block(pick(f, rel), kind, root, (f.parent / rel) if rel else spec_file))
        except (OSError, ValueError) as e: errors.append(f"docs: {f}: {e}"); continue
        if new != old:
            if check: errors.append(f"docs: '{f}' is stale; run --render-docs")
            else: f.write_bytes(new.encode("utf-8"))
    return errors

def _component_diagram(spec: Spec) -> str:
    """Mermaid flowchart: components and their data models grouped by layer (dashed boxes), then domain (solid boxes), resolved capability dependencies, data ownership/lineage, status styling.
    Persisted data models (namespace or storage_role) are cylinders; logical-only ones are dashed boxes. External components are hexagons outside the system listing their API;
    runtime-mediated (via) dependencies are dashed. Node IDs are prefixed per kind so equal IDs never collide."""
    mid = lambda k, s: k + "_" + "".join(c if c.isalnum() else "_" for c in s)
    node = lambda x: f'{mid("c", x.id)}[["{x.id} v{x.version}<br>subsystem: {x.realized_by}<br>{x.status}"]]' if x.realized_by else f'{mid("c", x.id)}["{x.id} v{x.version}<br>{x.status}"]'
    stored = lambda d: bool(d.namespace or d.storage_role)
    data = lambda d: f'{mid("d", d.id)}[("{d.id}<br>{d.namespace or d.storage_role}<br>{d.classification}")]' if stored(d) else f'{mid("d", d.id)}("{d.id}<br>{d.classification}")'
    owner = {c.id: c for c in spec.components}
    ext = lambda c: bool(c and c.external)
    lay = lambda c: c.layer if c and c.layer in spec.system.layer_ids else None
    dom = lambda c: c.domain if c and c.domain in {d.id for d in spec.system.domains} else None
    def group(layer, ind):
        out = []
        for g in [*(d.id for d in spec.system.domains), None]:
            body = [node(c) for c in spec.components if not ext(c) and lay(c) == layer and dom(c) == g]
            body += [data(d) for d in spec.data_models if not ext(owner.get(d.owner)) and lay(owner.get(d.owner)) == layer and dom(owner.get(d.owner)) == g]
            if body and g: out += [f'{ind}subgraph {mid("g", f"{layer}_{g}" if layer else g)}["{g}"]', *[f"{ind}  {x}" for x in body], f"{ind}end"]
            else: out += [f"{ind}{x}" for x in body]
        return out
    out, layers = ["graph TB", f'  subgraph {mid("s", spec.system.id)}["{spec.system.id} v{spec.system.version} ({spec.system.status})"]'], []
    for layer in spec.system.layer_ids:
        if body := group(layer, "      "): out += [f'    subgraph {mid("l", layer)}["{layer}"]', *body, "    end"]; layers.append(mid("l", layer))
    out += group(None, "    ") + ["  end"]
    bare = lambda xs: {r.partition("@^")[0] for x in spec.components for r in getattr(x, xs)}
    test_only = bare("test_requires") - bare("requires")
    out += [f'  {mid("c", c.id)}{{{{"{c.id} v{c.version}<br>external {c.status}<br>API: {", ".join(p for p in c.provides if p not in test_only)}"}}}}' for c in spec.components if c.external]
    out += [f"  {data(d)}" for d in spec.data_models if ext(owner.get(d.owner))]
    resolved = resolve_capabilities(spec)
    for c in spec.components:
        out += [f"  {mid('c', c.id)} -.->|{k} via {_via(c)[k]}| {mid('c', p)}" if k in _via(c) else f"  {mid('c', c.id)} -->|{k}| {mid('c', p)}" for k, p in resolved.get(c.id, {}).items()]
        out += [f"  {mid('c', c.id)} -.->|owns| {mid('d', d)}" for d in c.owns_data]
    for d in spec.data_models:
        out += [f"  {mid('d', d.id)} -.->|derived_from| {mid('d', x)}" for x in d.derived_from]
    colors = {"draft": "#eee,stroke:#999,color:#333", "specified": "#cce5ff,stroke:#36c", "verified": "#d5f5d5,stroke:#393", "deprecated": "#fdd,stroke:#c33,stroke-dasharray:4"}
    out += [f"  classDef {s} fill:{v}" for s, v in colors.items()] + ["  classDef logical stroke-dasharray:4"]
    out += [f"  style {l} stroke-dasharray:6 4" for l in layers]
    out += [f"  class {','.join(mid('c', c.id) for c in spec.components if c.status == s)} {s}" for s in STATUS if any(c.status == s for c in spec.components)]
    if lg := [mid("d", d.id) for d in spec.data_models if not stored(d)]: out += [f"  class {','.join(lg)} logical"]
    return "\n".join(out)

def formal_assessment_gaps(spec: Spec) -> dict:
    """Internal active components with no formal_assessment (`unassessed`), and those assessed as applicable with no passing model-check or proof record
    (cited by the assessment, or on a requirement targeting the component or a capability it provides, or naming it as subject): `no_evidence` when no accepted risk
    is named by `formal_assessment.risk`, else `accepted_gaps` (component -> risk ID)."""
    sup, reqs = _superseded(spec), {r.id: r for r in spec.requirements}
    cs = [c for c in spec.components if not c.external and c.status != "deprecated"]
    def proven(c):
        mine = {c.id, *c.provides}
        return any(e.method in ("model-check", "proof") and e.passed and not e.skipped and e.id not in sup and
                   (e.id in c.formal_assessment.evidence or (e.subject_id or (reqs[e.requirement_id].target if e.requirement_id in reqs else None)) in mine) for e in spec.evidence)
    accepted = {k.id for k in spec.risks if k.treatment == "acceptance" and k.residual_accepted}
    gaps = [c for c in cs if c.formal_assessment and c.formal_assessment.applies and not proven(c)]
    return {"unassessed": sorted(c.id for c in cs if not c.formal_assessment),
            "no_evidence": sorted(c.id for c in gaps if c.formal_assessment.risk not in accepted),
            "accepted_gaps": {c.id: c.formal_assessment.risk for c in sorted(gaps, key=lambda c: c.id) if c.formal_assessment.risk in accepted}}

def _acceptance_anchor(git, rel: str) -> str | None:
    """The newest commit of the spec file that changed any field of `system.acceptance` (compared as parsed YAML, so a reformat or comment is no re-acceptance), or None when HEAD has none."""
    def acc(c):
        try: return ((yaml.safe_load(git("show", f"{c}:./{rel}").stdout) or {}).get("system") or {}).get("acceptance")
        except (yaml.YAMLError, AttributeError): return None
    cs = git("log", "--format=%H", "--", rel).stdout.split()
    if not cs or (cur := acc(cs[0])) is None: return None
    for i, c in enumerate(cs):
        if i + 1 == len(cs) or (prev := acc(cs[i + 1])) != cur: return c
        cur = prev

def acceptance_report(spec: Spec, root: str | Path | None = None, spec_file: str | Path | None = None) -> dict | None:
    """The recorded acceptance with whether its stage passes now and why it may be stale: evidence dated after the acceptance date (runs are inherited), subject_bindings recorded at another revision
    and, with `root` in a git checkout, an unknown or non-ancestor revision and commits since it touching an internal component's source_paths (and the spec file, after the later of `revision` and the newest commit that changed any `system.acceptance` field) (`changed_since_acceptance`: component or 'spec' -> commits).
    `code_checked` says whether the git comparison ran, so a current acceptance without it is not read as 'nothing changed'."""
    if not (a := spec.system.acceptance): return None
    sup, day = _superseded(spec), lambda t: t.date() if isinstance(t, datetime) else t
    stale = [f"evidence '{e.id}' dated {day(e.timestamp)}, after acceptance" for e in spec.evidence if e.id not in sup and e.timestamp and day(e.timestamp) > a.accepted_on]
    stale += [f"subject '{k}' bound at revision {b.revision}, accepted {a.revision}" for k, b in spec.subject_bindings.items() if b.revision != a.revision]
    changed, checked, stable = {}, False, list(stale)  # `stable`: what survives a squash or another checkout (no hashes, counts or local paths), for committed docs
    if root is not None:
        root = Path(root).resolve()
        git = lambda *x: subprocess.run(["git", "-C", str(root), *x], capture_output=True, text=True, timeout=60, check=False)
        try: inside = git("rev-parse", "--is-inside-work-tree").stdout.strip() == "true"
        except (OSError, subprocess.SubprocessError): inside = False
        if inside:
            checked = True
            if git("rev-parse", "--verify", "--quiet", a.revision + "^{commit}").returncode: (stale.append(f"revision {a.revision} is not a known commit in {root}"), stable.append(f"revision {a.revision} is not a known commit"))
            elif git("merge-base", "--is-ancestor", a.revision, "HEAD").returncode: (stale.append(msg := f"revision {a.revision} is not an ancestor of HEAD (squash or rebase merge?)"), stable.append(msg))
            else:
                sf = Path(spec_file).resolve() if spec_file else None
                targets = [(c.id, f"component '{c.id}'", c.source_paths) for c in spec.components if not c.external and c.source_paths]
                since = {}  # the acceptance is committed after the revision it records: count spec commits only after the later of that commit and the revision
                if sf and sf.is_relative_to(root):
                    targets.append(("spec", "the spec", [str(sf.relative_to(root))]))
                    if anchor := _acceptance_anchor(git, str(sf.relative_to(root))): since["spec"] = a.revision if not git("merge-base", "--is-ancestor", anchor, a.revision).returncode else anchor
                for key, label, paths in targets:
                    if paths and (key != "spec" or key in since) and (cs := git("log", "--format=%h", f"{since.get(key, a.revision)}..HEAD", "--", *paths).stdout.split()):
                        changed[key] = cs; stale.append(f"{label} changed in {len(cs)} commit{'s' * (len(cs) > 1)} since acceptance ({', '.join(cs[:5])}{', ...' * (len(cs) > 5)})")
    return {**a.model_dump(mode="json"), "passes": not validate_spec(spec, a.stage), "stale": stale, "stable": stable + ([f"changed since acceptance: {', '.join(changed)}"] if changed else []), "code_checked": checked, "changed_since_acceptance": changed}

def stage_reports(spec: Spec, stage: str, scope: list[str] | None = None, root: str | Path | None = None, spec_file: str | Path | None = None) -> dict:
    """What a stage run reports besides errors (residual risks, waivers, proposed, omitted categories, formal gaps, acceptance, deferred scope); shown whichever check flags are added."""
    out = {"residual_risks": residual_risks(spec), "waivers": [k.id for k in active_waivers(spec, stage)], "proposed": sorted(r.id for r in _active(spec) if r.proposed),
           "omitted_categories": [c for c in CATEGORIES if spec.system.verification_categories and c not in spec.system.verification_categories],
           **{f"formal_{k}": v for k, v in formal_assessment_gaps(spec).items()}, **({"acceptance": acc} if (acc := acceptance_report(spec, root, spec_file)) else {})}
    if stage == "release" and (d := deferred_scope(spec, scope))["requirements"]: out["deferred"] = d
    return out

def residual_risks(spec: Spec) -> list[str]:
    return [r.id for r in spec.risks if r.residual_accepted]

def impact_analysis(spec: Spec, target_id: str) -> dict[str, list[str]]:
    seen, todo = set(), [target_id]
    while todo:
        x = todo.pop()
        if x in seen: continue
        seen.add(x)
        todo += [c.id for c in spec.components if x in {r.partition("@^")[0] for r in c.requires} or (x == target_id and (x in c.provides or x in {r.partition("@^")[0] for r in c.test_requires} and _import_cap(spec, x) is not None))]
        todo += [d.id for d in spec.data_models if x in d.derived_from]
        todo += [y for c in spec.components if c.id == x for y in c.provides + c.owns_data]
        todo += [d.owner for d in spec.data_models if d.id == x]
    reqs = {r.id for r in spec.requirements if r.target in seen | {spec.system.id} or r.id == target_id}
    while new := {r.id for r in spec.requirements if r.id not in reqs and reqs & {*r.depends_on, *r.refines}}: reqs |= new
    ids = lambda xs: [x.id for x in xs if x.id in seen]
    return {
        "components": ids(spec.components),
        "capabilities": ids(spec.capabilities),
        "data_models": ids(spec.data_models),
        "requirements": [r.id for r in spec.requirements if r.id in reqs],
        "invalidated_evidence": [e.id for e in spec.evidence if e.subject_id in seen or (e.requirement_id in reqs and (e.requirement_id == target_id or not (q := next((r for r in spec.requirements if r.id == e.requirement_id), None)) or not q.applies_to))],
        "tests": list(dict.fromkeys(t for c in spec.components if c.id in seen for t in c.test_paths)),
    }

def impact_paths(spec: Spec, paths: list[str]) -> dict[str, list[str]]:
    """Impact of changed repository paths: each maps to the component whose source_paths or test_paths contain it (longest match); the union of their impact (with the `tests` paths and selectors to run) plus `changed_components` and `unmapped_paths`."""
    norm = lambda p: PurePosixPath(p.replace("\\", "/")).as_posix().removeprefix("./")
    roots = [(norm(t), c.id) for c in spec.components if not c.external for t in [*c.source_paths, *c.test_paths] if not _is_selector(t)]
    owner = lambda p: max(((len(t), c) for t, c in roots if p == t or p.startswith(t.rstrip("/") + "/")), default=(0, None))[1]
    hit = {p: owner(p) for p in map(norm, paths)}
    comps = list(dict.fromkeys(c for c in hit.values() if c))
    out = {"changed_components": comps, "unmapped_paths": [p for p, c in hit.items() if not c]}
    for c in comps:
        for k, v in impact_analysis(spec, c).items(): out[k] = list(dict.fromkeys([*out.get(k, []), *v]))
    return {**{k: [] for k in ("components", "capabilities", "data_models", "requirements", "invalidated_evidence", "tests")}, **out}

class ReturnResult(M):
    """One verification result an agent returns for a requirement; maps 1:1 to an Evidence record."""
    requirement: str = F("Requirement ID.")
    requirement_version: str = F("Requirement version verified.")
    method: Literal["test", "proof", "model-check", "analysis", "inspection"] = F("Verification method.")
    passed: bool = F("Result.")
    provenance: str = F("Artifact or tool reference, e.g. 'tests/checkout/test_x.py::test_x'.")
    subject_revision: str | None = F("Source revision the result was produced against.", None)
    environment: str | None = F("Where it ran (host, OS or CI job).", None)
    criteria: list[str] = F("Requirement criteria this result covers; empty covers the whole requirement.", [])
    skipped: list[str] = F("Skipped check names/reasons; partial results cannot verify.", [])

class Unmet(M):
    """A requirement the handoff did not satisfy."""
    requirement: str = F("Requirement ID.")
    reason: str = Field(min_length=1, description="Why it is unmet.")

class Finding(M):
    """A new fact surfaced while implementing (feeds constitution self-improvement)."""
    kind: Literal["model-gap", "hidden-coupling", "failure-mode", "assumption"] = F("Finding type.")
    text: str = F("What was found.")

class HandoffReturn(M):
    """What an implementer returns for a bounded component handoff (constitution § Implementation Handoff)."""
    component: str = F("Component ID the handoff targeted.")
    base: str | None = F("Spec/source revision the handoff started from.", None)
    results: list[ReturnResult] = F("Requirement-linked verification results.", [])
    unmet: list[Unmet] = F("Requirements not satisfied, each with a reason.", [])
    changed: list[str] = F("Repository-relative paths changed.", [])
    findings: list[Finding] = F("Newly discovered facts or model gaps.", [])

def return_json_schema() -> dict:
    return {"$schema": "https://json-schema.org/draft/2020-12/schema", **HandoffReturn.model_json_schema()}

def check_return(spec: Spec, ret: HandoffReturn, allow: list[str] = ()) -> list[str]:
    """Check a handoff return against the spec: no silently dropped requirements, results match current versions and component scope, failures are listed unmet, changes stay in scope."""
    c = next((x for x in spec.components if x.id == ret.component), None)
    if c is None: return [f"return: unknown component '{ret.component}'"]
    scope = {c.id, *c.provides, *c.owns_data}
    reqs = {r.id: r for r in spec.requirements if r.status != "deprecated"}
    applicable = {i for i, r in reqs.items() if r.target in scope}
    errors, seen, unmet, cover = [], set(), {u.requirement for u in ret.unmet}, {}
    for r in ret.results:
        q = reqs.get(r.requirement)
        if q is None: errors.append(f"return: unknown or deprecated requirement '{r.requirement}'"); continue
        got = cover.setdefault(r.requirement, set()); mine = {q.ckey(c) or c for c in r.criteria} or set(q.crit)
        if got & mine: errors.append(f"return: duplicate result for '{r.requirement}'")
        if bad := [c for c in r.criteria if q.ckey(c) is None]: errors.append(f"return: result for '{r.requirement}' names unknown criteria {bad}")
        if r.passed: got |= mine
        seen.add(r.requirement)
        if r.requirement not in applicable: errors.append(f"return: requirement '{r.requirement}' does not apply to component '{c.id}'")
        if r.requirement_version != q.version: errors.append(f"return: result for '{r.requirement}' has version {r.requirement_version}, current is {q.version}")
        if r.passed and r.skipped: errors.append(f"return: passing result for '{r.requirement}' has skipped checks; partial results cannot verify")
        if not r.passed and r.requirement not in unmet: errors.append(f"return: failing result for '{r.requirement}' is not listed in unmet")
        if r.method == "test" and c.test_paths and not _under_tests(r.provenance, c.test_paths): errors.append(f"return: test provenance '{r.provenance}' for '{r.requirement}' is outside test_paths of '{c.id}'")
    errors += [f"return: criteria {missing} of '{i}' not covered by passing results (cover them or list '{i}' as unmet)" for i in sorted(seen - unmet)
               if i in applicable and (missing := [c for c in reqs[i].crit if c not in cover[i]]) and not any(r.requirement == i and not r.passed for r in ret.results)]
    for u in ret.unmet:
        if u.requirement not in reqs: errors.append(f"return: unmet requirement '{u.requirement}' is unknown or deprecated")
    errors += [f"return: requirement '{i}' is neither a result nor unmet" for i in sorted(applicable - seen - unmet)]
    return errors + check_scope(spec, c.id, ret.changed, allow)

def check_imports(spec: Spec, root: str | Path, base: str | Path, overrides: dict[str, str | Path] | None = None) -> list[str]:
    """Verify each import pin and subsystem realization against the imported spec file: `overrides[import id]` if given, else `path` (resolved from base, must stay under root), else a vendored copy `imports/<id>.yaml` next to the spec when `path` is missing or leaves the root. Messages name the file actually read. The pin's sha256 verifies whichever file is used."""
    root, base, errors = Path(root).resolve(), Path(base).resolve(), []
    pcaps, pdms, dfr = {c.id: c for c in spec.capabilities}, {d.id: d for d in spec.data_models}, deferred_scope(spec)
    dreq, dent = set(dfr["requirements"]), set(dfr["entities"])
    for i in spec.system.imports:
        p, ov = Path(i.path.replace("\\", "/")), (overrides or {}).get(i.id)
        t, where = (Path(ov).resolve(), f"{ov} (--import-path override; declared path {i.path})") if ov else ((base / p).resolve(), i.path)
        if not ov:
            unsafe = p.is_absolute() or PurePosixPath(p.as_posix()).is_absolute() or bool(PureWindowsPath(i.path).drive) or not t.is_relative_to(root)
            if (unsafe or not t.is_file()) and (v := (base / "imports" / f"{i.id}.yaml").resolve()).is_file():
                t, where = v, f"{v.relative_to(root) if v.is_relative_to(root) else v} (vendored copy; declared path {i.path})"
            elif unsafe: errors.append(f"imports: unsafe or outside-root path '{i.path}' for '{i.id}'"); continue
        try: other = load_spec(t)
        except (OSError, yaml.YAMLError, ValidationError, IncludeError) as e: errors.append(f"imports: cannot load '{where}' for '{i.id}': {e}" + (f" (clone {i.link})" if i.link else "")); continue
        if other.system.version != i.version: errors.append(f"imports: '{i.id}' pins version {i.version}, spec is {other.system.version}")
        ocaps, odms = {c.id: c for c in other.capabilities}, {d.id: d for d in other.data_models}
        have, exported = {k: c.version for k, c in ocaps.items()}, set(other.system.exports) if other.system.exports is not None else set(ocaps)
        for k, v in i.capabilities.items():
            if k not in have: errors.append(f"imports: '{i.id}' capability '{k}' not found in {where}")
            elif k not in exported: errors.append(f"imports: '{i.id}' capability '{k}' is not exported by {where}")
            elif have[k] != v: errors.append(f"imports: '{i.id}' capability '{k}' pins {v}, spec has {have[k]}")
        if i.sha256 and hashlib.sha256(t.read_bytes()).hexdigest() != i.sha256: errors.append(f"imports: '{i.id}' sha256 mismatch for {where}")
        if i.mode == "baseline": errors += _check_baseline(spec, i, other, t.parent, root)
        oact, ook = {r.id: r for r in other.requirements if r.status != "deprecated"}, verified_requirements(other)
        for r in spec.requirements:
            if r.status == "deprecated": continue
            for x in [*r.depends_on, *r.refines]:
                if x.startswith(f"{i.id}:"):
                    rem = x.partition(":")[2]
                    if rem not in oact: errors.append(f"imports: '{i.id}' requirement '{rem}' referenced by '{r.id}' not found or deprecated in {where}")
                    elif r.id not in dreq and r.status == "verified" and (rem, oact[rem].version) not in ook:
                        errors.append(f"imports: '{i.id}' requirement '{rem}' referenced by '{r.id}' is not verified in {where}")
        oprov = {p for oc in other.components if not oc.external for p in oc.provides} & exported
        oext = {p.partition(":")[2] or p for oc in other.components if oc.external for p in oc.provides}
        oreq = {r.partition("@^")[0].partition(":")[2] or r.partition("@^")[0] for oc in other.components if not oc.external for r in oc.requires} & oext
        for c in [c for c in spec.components if c.realized_by == i.id]:
            for k in c.provides:
                if k not in oprov: errors.append(f"imports: '{i.id}' realizing '{c.id}' does not provide and export capability '{k}'")
                elif k in pcaps and k in ocaps:
                    if not _ver_ok(pcaps[k].version, ocaps[k].version): errors.append(f"imports: '{i.id}' realizing '{c.id}' capability '{k}' version {ocaps[k].version} is incompatible with {pcaps[k].version}")
                    errors += [f"imports: '{i.id}' realizing '{c.id}' capability '{k}': {ce}" for ce in check_compatibility(pcaps[k], ocaps[k])]
            creq = {r.partition("@^")[0].partition(":")[2] or r.partition("@^")[0] for r in c.requires}
            errors += [f"imports: '{i.id}' realizing '{c.id}' requires external capability '{k}' not required by '{c.id}'" for k in sorted(oreq - creq)]
            cdms = set(c.owns_data) | {x for k in c.provides if k in pcaps and pcaps[k].interface for xs in (pcaps[k].interface.request, pcaps[k].interface.response) for x in _list(xs)}
            for d in sorted(cdms):
                if d in pdms and d in odms:
                    errors += [f"imports: '{i.id}' realizing '{c.id}' data model '{d}': {de}" for de in check_data_compatibility(pdms[d], odms[d])]
            if c.status == "verified" and c.id not in dent and (other.system.status != "verified" or validate_spec(other, "release")):
                errors.append(f"imports: '{i.id}' realizing verified component '{c.id}' is not release-verified")
    return errors

def _safe(root: Path, base: Path, rel: str) -> Path | None:
    p = Path(rel.replace("\\", "/"))
    return None if p.is_absolute() or PureWindowsPath(rel).drive or not (t := (base / p).resolve()).is_relative_to(root) else t

def check_workspace(path: str | Path, stage: str = "release") -> list[str]:
    """Validate every member at stage and its imports; imports target members, links agree, system IDs are unique and import edges are acyclic. Offline: members must already be checked out."""
    path = Path(path).resolve(); root, errors, specs, at, link = path.parent, [], {}, {}, lambda u: u and u.rstrip("/").removesuffix(".git")
    try: ws = Workspace.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")))
    except (OSError, yaml.YAMLError, ValidationError) as e: return [f"workspace: {e}"]
    if len({m.id for m in ws.members}) < len(ws.members): errors.append("workspace: duplicate member IDs")
    for m in ws.members:
        if (t := _safe(root, root, m.path)) is None: errors.append(f"workspace: member '{m.id}' has unsafe or outside-root path '{m.path}'"); continue
        try: specs[m.id] = load_spec(t)
        except (OSError, yaml.YAMLError, ValidationError, IncludeError) as e: errors.append(f"workspace: member '{m.id}' cannot load '{m.path}': {e}" + (f" (clone {m.link})" if m.link else "")); continue
        at[t] = m.id
        errors += [f"{m.id}: {e}" for e in validate_spec(specs[m.id], m.stage or stage)]
    sids = [s.system.id for s in specs.values()]
    errors += [f"workspace: system ID '{i}' is declared by more than one member" for i in sorted({i for i in sids if sids.count(i) > 1})]
    members, deps = {m.id: m for m in ws.members}, {k: set() for k in specs}
    for k, s in specs.items():
        base = (root / members[k].path).resolve().parent
        errors += [f"{k}: {e}" for e in check_imports(s, root, base)]
        for i in s.system.imports:
            t = _safe(root, base, i.path)
            if t is None or t not in at: errors.append(f"{k}: import '{i.id}' targets '{i.path}', which is not a workspace member" if t else f"{k}: import '{i.id}' has unsafe path"); continue
            deps[k].add(at[t])
            if i.link and members[at[t]].link and link(i.link) != link(members[at[t]].link): errors.append(f"{k}: import '{i.id}' link {i.link} differs from member '{at[t]}' link {members[at[t]].link}")
    while (free := [k for k, d in deps.items() if not d]):
        deps = {k: d - set(free) for k, d in deps.items() if k not in free}
    if deps: errors.append(f"workspace: import cycle among members {', '.join(sorted(deps))}")
    return errors

def _deviations(base, derived, path: str, out: list[str]) -> None:
    """Paths where baseline content is changed or removed; additions are ignored."""
    if isinstance(base, dict) and isinstance(derived, dict):
        for k, v in base.items():
            if k not in derived: out.append(f"{path}/{k}")
            else: _deviations(v, derived[k], f"{path}/{k}", out)
    elif isinstance(base, list) and isinstance(derived, list) and all(isinstance(x, dict) and "id" in x for x in base):
        idx = {x["id"]: x for x in derived if isinstance(x, dict) and "id" in x}
        for x in base:
            if x["id"] not in idx: out.append(f"{path}/{x['id']}")
            else: _deviations(x, idx[x["id"]], f"{path}/{x['id']}", out)
    elif isinstance(base, list) and isinstance(derived, list):
        if any(x not in derived for x in base): out.append(path)
    elif base != derived: out.append(path)

def _check_baseline(spec: Spec, i: SpecImport, other: Spec, base: Path, root: Path) -> list[str]:
    """Baseline import: artifact digests, then every changed or removed baseline element is covered by a refinement, and every refinement by a deviation."""
    errors, devs = [], []
    for rel, digest in i.artifacts.items():
        f = (base / rel).resolve()
        if not f.is_relative_to(root) or not f.is_file(): errors.append(f"imports: '{i.id}' baseline artifact '{rel}' missing or outside root")
        elif hashlib.sha256(f.read_bytes()).hexdigest() != digest: errors.append(f"imports: '{i.id}' baseline artifact '{rel}' modified")
    dump = lambda x: x.model_dump(mode="json", exclude_defaults=True)
    for kind, mine, theirs in [("requirements", spec.requirements, other.requirements), ("risks", spec.risks, other.risks)]:
        have, ok = {x.id: dump(x) for x in mine}, set(i.allow_fields.get(kind, [])) | {"id"}
        for x in theirs:
            d, b = have.get(i.id_prefix.get(kind, "") + x.id), dump(x)
            if d is None: devs.append(f"{kind}/{x.id}"); continue
            devs += [f"{kind}/{x.id}/{k}" for k in sorted(set(b) | set(d)) if k not in ok and b.get(k) != d.get(k)]
    for kind in ("views", "experiences"):
        ok = set(i.allow_fields.get(kind, []))
        strip = lambda xs, f: [{k: v for k, v in f(x).items() if k not in ok} for x in xs]
        _deviations(strip(getattr(other, kind), dump), strip(getattr(spec, kind), lambda x: x.model_dump(mode="json")), kind, devs)
    _deviations(other.state_sets, spec.state_sets, "state_sets", devs)
    declared, used = {r.path for r in i.refinements}, set()
    for d in devs:
        parts = d.split("/")
        hit = next(("/".join(parts[:n]) for n in range(len(parts), 0, -1) if "/".join(parts[:n]) in declared), None)
        if hit: used.add(hit)
        else: errors.append(f"imports: '{i.id}' undeclared deviation from baseline: {d}")
    errors += [f"imports: '{i.id}' refinement '{p}' names no deviation" for p in sorted(declared - used)]
    return errors

def _report(paths: list[str], tmap: dict | None = None) -> list[tuple[str, list[str], bool, ET.Element, str | None, str]]:
    """JUnit testcases as (test id, bound 'requirement@version' refs, passed, enclosing testsuite, test file, the runner's own report ID before any `--test-map` provenance). The test id is the `test` property, else classname::name; refs are `verifies` properties; the file is the `file` property or attribute, else the `<file>::` prefix of a `test` property."""
    out = []
    for path in paths:
        for ts in ET.parse(path).getroot().iter("testsuite"):
            for tc in ts.findall("testcase"):
                props = [(x.get("name"), x.get("value", "")) for x in tc.iter("property")]
                test = next((v for k, v in props if k == "test"), None)
                rid, refs = test or f"{tc.get('classname')}::{tc.get('name')}", [v for k, v in props if k == "verifies"]
                ent = (tmap or {}).get(rid) or {}
                ent = {"verifies": ent} if isinstance(ent, (str, list)) else ent
                test = test or ent.get("test"); tid = test or rid
                vs = ent.get("verifies") or []
                refs += [v for v in ([vs] if isinstance(vs, str) else vs) if v not in refs]
                out.append((tid, refs,
                            not any(tc.find(t) is not None for t in ("failure", "error", "skipped")), ts,
                            next((v for k, v in props if k == "file"), None) or tc.get("file") or (test.partition("::")[0] if test and "::" in test else None), rid))
    return out

def load_test_map(path: str | Path) -> dict[str, str | list[str] | dict]:
    """YAML or JSON map of report test ID -> `requirement@version`, a list of them, or `{verifies: requirement@version | [list], test: <file>::<name>}` (either key): applied as if the test carried those `verifies` properties and, for `test`, the `test` property (the provenance evidence cites), for runners such as cargo-nextest whose JUnit IDs are `<binary-id>::<name>`."""
    m = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    ref = lambda v: isinstance(v, str) and "@" in v
    refs = lambda v: ref(v) or isinstance(v, list) and v and all(ref(x) for x in v)
    ok = lambda v: refs(v) or isinstance(v, dict) and v and set(v) <= {"verifies", "test"} and all(refs(x) if k == "verifies" else isinstance(x, str) for k, x in v.items())
    if not isinstance(m, dict) or not all(isinstance(k, str) and ok(v) for k, v in m.items()): raise ValueError(f"test map '{path}' must map test IDs to 'requirement@version', a list of them, or {{verifies: requirement@version | list, test: provenance}}")
    return m

def _selector_prefix(sel: str, selectors: dict[str, str] | None = None) -> str | None:
    """Report-ID prefix of the tests a `test_paths` runner selector stands for: `selectors[sel]`, else `store::` for nextest `-p store`."""
    return (selectors or {}).get(sel) or (f"{m[1]}::" if (m := re.fullmatch(r"nextest::(?:-p|--package)[ =](\S+)", sel)) else None)

def _tree_files(root: Path, base: Path) -> list[Path]:
    """Files under `base` (a directory or file inside `root`), sorted, for scans that must not read build output: with git, the tracked and untracked-but-not-ignored files (`git ls-files --cached --others --exclude-standard`); without it, every file except under hidden, `target*`, `node_modules`, `venv` and `__pycache__` directories."""
    if base.is_file(): return [base]
    try: r = subprocess.run(["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", str(base.relative_to(root)) or "."], capture_output=True, text=True) if base.is_dir() else None
    except OSError: r = None  # no git binary
    if r and r.returncode == 0: return sorted({f for x in r.stdout.split("\0") if x and (f := root / x).is_file() and f.resolve().is_relative_to(root)})
    skip = lambda parts: any(p.startswith((".", "target")) or p in {"node_modules", "venv", "__pycache__"} for p in parts)
    return sorted(f for f in base.rglob("*") if f.is_file() and not skip(f.relative_to(base).parts[:-1]) and f.resolve().is_relative_to(root)) if base.is_dir() else []

_MOD = re.compile(r'(?:#\[path\s*=\s*"([^"]+)"\]\s*)?(?:pub(?:\([^)]*\))?\s+)?\bmod\s+(\w+)\s*([;{])')

def _rs_module_file(src: Path, mods: list[str]) -> tuple[Path, list[str]] | None:
    """The file that holds module path `mods` below the Rust crate root `src`: follows `mod x;` declarations (`x.rs`, `x/mod.rs`, `#[path = "..."]`) and stays in the file for inline `mod x {}`; returns the file and the inline modules below it (the module path the file itself stands for is dropped), None when a module is not declared (macros, cfg tricks)."""
    f, inline = src, []
    for m in mods:
        try: found = next((x for x in _MOD.findall(re.sub(r"//.*", "", f.read_text(encoding="utf-8", errors="replace"))) if x[1] == m), None)
        except OSError: return None
        if not found: return None
        if found[2] == "{": inline.append(m); continue
        base = (f.parent if f == src or f.name == "mod.rs" else f.with_suffix("")).joinpath(*inline)
        nxt = next((c for c in ([f.parent / found[0]] if found[0] else [base / f"{m}.rs", base / m / "mod.rs"]) if c.is_file()), None)
        if not nxt: return None
        f, inline = nxt, []
    return f, inline

def nextest_test_map(spec: Spec, runs: list[tuple[list[str], dict]], root: str | Path = ".") -> tuple[dict, list[str]]:
    """A `--test-map` for cargo-nextest JUnit reports, which carry no file: `{report ID: {test: '<file>::<path within the file>::<fn>', verifies: [...]}}` and the IDs it could not resolve. `runs` pairs JUnit paths with the `cargo metadata --format-version 1 --no-deps` output of the workspace (or crate) they ran in: a nextest `classname` is a binary ID (`pkg` for the library's unit tests, `pkg::name` for an integration test, `pkg::bin/name`, `pkg::example/name`), mapped to its target's source file, then through `mod` declarations along the test's module path; the modules the file itself stands for are dropped (`src/store.rs::tests::round_trips`, as `--check-test-names` expects), inline ones kept. Paths are relative to `root`. `verifies` lists the requirements of non-superseded `test` evidence that cites the file, the exact test, or a nextest `test_paths` selector (`nextest::-p pkg`) covering it."""
    base, sup = Path(root).resolve(), _superseded(spec)
    ev, out, bad = [e for e in spec.evidence if e.method == "test" and e.id not in sup], {}, []
    decl = {t for c in spec.components for t in c.test_paths if _is_selector(t)}
    for paths, metadata in runs:
        ids = {}
        for p in metadata.get("packages", []):
            for t in p.get("targets", []):
                k = t.get("kind", [])
                ids[p["name"] if set(k) & {"lib", "rlib", "dylib", "cdylib", "staticlib", "proc-macro"} else f"{p['name']}::{t['name']}" if "test" in k else f"{p['name']}::{k[0]}/{t['name']}" if k else None] = Path(t["src_path"])
        for path in paths:
            for tc in ET.parse(path).getroot().iter("testcase"):
                cls, name = tc.get("classname", ""), tc.get("name", "")
                rid, src = f"{cls}::{name}", ids.get(cls)
                hit = src and _rs_module_file(src, name.split("::")[:-1])
                if not hit or not hit[0].resolve().is_relative_to(base): bad.append(rid); continue
                file = hit[0].resolve().relative_to(base).as_posix(); test = "::".join([file, *hit[1], name.split("::")[-1]])
                refs = sorted({f"{e.requirement_id}@{e.requirement_version}" for e in ev if e.provenance in (file, test) or e.provenance in decl and (pre := _selector_prefix(e.provenance)) and rid.startswith(pre)})
                out[rid] = {"test": test, **({"verifies": refs} if refs else {})}
    return out, bad

def check_report(spec: Spec, paths: list[str], root: str | Path | None = None, globs: list[str] = (), scope: str = "all", tmap: dict | None = None, notes: dict | None = None, selectors: dict[str, str] | None = None, patterns: list[str] = (), max_unbound: int | None = None) -> list[str]:
    """Every reported test binds exactly one current requirement version; non-superseded `test` evidence is present in the reports and agrees on requirement, version and result (§ 8).
    With root and globs (file-name patterns such as `test_*.py`, `*.test.ts`, `*_test.go`), every matching file under a component's `test_paths` also has at least one reported test, so tests that never run cannot escape the binding check; `patterns` (regexes, matched per line against file content) do the same for languages whose tests live in ordinary source files (Rust `#[test]`, Go `func Test`).
    Evidence citing a test file (`tests/kv.rs`) or a `test_paths` runner selector (`nextest::-p store`) matches the reported tests under it (by file, or by ID prefix: `store::` for nextest `-p store`, else `selectors[selector]`): present when any matches, in agreement when all passed and any binding is the record's requirement.
    scope="evidence" (brownfield adoption) checks only the tests named by `test` evidence (and those under a cited file or selector) for presence and result against the evidence's own binding: a test may have no binding or several, but any it has must include the record's requirement version; the other reported tests are counted in notes["unbound"] (grouped by owning component and file in notes["unbound_by"]: the file's most specific `source_paths`/`test_paths` entry, else a selector's report-ID prefix, else `(unowned)`), not errors, unless more than `max_unbound` (a ratchet) are unbound. tmap supplies bindings (see load_test_map)."""
    reqs, sup, errors, seen = {r.id: r for r in spec.requirements}, _superseded(spec), [], {}
    rep, evs = _report(paths, tmap), [e for e in spec.evidence if e.method == "test" and e.id not in sup]
    root_ = Path(root).resolve() if root is not None else None
    norm = lambda f: (lambda p: (p.resolve().relative_to(root_) if root_ and p.is_absolute() and p.resolve().is_relative_to(root_) else p).as_posix().removeprefix("./"))(Path(f.replace("\\", "/")))
    tids, decl = {t for t, *_ in rep}, {t for c in spec.components for t in c.test_paths if _is_selector(t)}
    def under(p: str) -> list:
        if p in tids: return []
        if "::" not in p: return [x for x in rep if x[4] and norm(x[4]) == norm(p)]
        pre = _selector_prefix(p, selectors)
        return [x for x in rep if p in decl and pre and x[5].startswith(pre)]
    groups = {e.id: under(e.provenance) for e in evs}
    named = {e.provenance for e in evs} | {x[0] for g in groups.values() for x in g}
    ub = [x for x in rep if scope == "evidence" and x[0] not in named]
    cp = [(c.id, norm(p)) for c in spec.components for p in c.source_paths + c.test_paths if not _is_selector(p)]
    cpre = [(c.id, pre) for c in spec.components for t in c.test_paths if _is_selector(t) and (pre := _selector_prefix(t, selectors))]
    def comp(x):
        f = norm(x[4]) if x[4] else None
        hits = [(len(p), c) for c, p in cp if f and (p in ("", ".") or f == p or f.startswith(p.rstrip("/") + "/"))]
        return max(hits)[1] if hits else next((c for c, pre in cpre if x[5].startswith(pre)), "(unowned)")
    internal = {c.id for c in spec.components if not c.external}
    owned = [x for x in ub if comp(x) in internal]
    if notes is not None:
        notes["unbound"], notes["unbound_owned"], notes["unbound_foreign"], by = len(ub), len(owned), [], {}
        for x in ub: f = by.setdefault(comp(x), {}); k = norm(x[4]) if x[4] else "(no file)"; f[k] = f.get(k, 0) + 1
        notes["unbound_by"] = by; notes["unbound_foreign"] = sorted(set(by) - internal)
    if max_unbound is not None and len(owned) > max_unbound: errors.append(f"report: {len(owned)} reported tests owned by internal components are named by no evidence, more than --max-unbound {max_unbound}: {', '.join(x[0] for x in owned[:20])}" + (f" and {len(owned) - 20} more" if len(owned) > 20 else ""))
    for tid, refs, passed, _, _, _ in rep:
        seen[tid] = (refs, passed)
        if scope == "evidence" and tid not in named: continue
        if len(refs) != 1 and scope != "evidence": errors.append(f"report: test '{tid}' must bind exactly one requirement, found {len(refs)}"); continue
        for ref in refs:
            rid, _, ver = ref.partition("@")
            if rid not in reqs: errors.append(f"report: test '{tid}' binds unknown requirement '{rid}'")
            elif reqs[rid].version != ver: errors.append(f"report: test '{tid}' binds '{rid}@{ver}', current version is {reqs[rid].version}")
    for e in evs:
        want = f"{e.requirement_id}@{e.requirement_version}"
        if e.provenance not in seen and groups[e.id]:
            g = groups[e.id]
            if bad := [x[0] for x in g if x[1] and (want not in x[1] if scope == "evidence" else x[1] != [want])]: errors.append(f"report: evidence '{e.id}' is for '{want}' but tests under '{e.provenance}' bind other requirements: {bad[:3]}")
            if (ok := all(x[2] for x in g)) != e.passed: errors.append(f"report: evidence '{e.id}' passed={e.passed} but the {len(g)} reported tests under '{e.provenance}' report passed={ok}")
        elif e.provenance not in seen: errors.append(f"report: evidence '{e.id}' provenance '{e.provenance}' is not in the run reports")
        else:
            refs, passed = seen[e.provenance]
            if (bool(refs) and want not in refs) if scope == "evidence" else refs != [want]: errors.append(f"report: evidence '{e.id}' is for '{want}' but the test binds {refs}")
            if passed != e.passed: errors.append(f"report: evidence '{e.id}' passed={e.passed} but the run reports passed={passed}")
    if root is not None and (globs or patterns):
        root = root_
        pats = [re.compile(p, re.M) for p in patterns]
        has = lambda f: any(g.search(f.read_text(errors="replace")) for g in pats)
        reported, nofile = {norm(x[4]) for x in rep if x[4]}, sum(1 for x in rep if not x[4])
        for c in spec.components:
            for tp in c.test_paths:
                if "::" in tp: continue
                if (base := _safe(root, root, tp)) is None: errors.append(f"report: component '{c.id}' test path '{tp}' is unsafe or outside the root"); continue
                for f in _tree_files(root, base):
                    rel = f.relative_to(root).as_posix()
                    if f.is_file() and rel not in reported and (any(fnmatch.fnmatch(f.name, g) for g in globs) or (pats and has(f))):
                        errors.append(f"report: test file '{rel}' of '{c.id}' has no reported tests (not run, deselected or not in the reports)" + (f"; {nofile} reported tests name no file" if nofile else ""))
    return errors

def evidence_from_report(spec: Spec, paths: list[str], tmap: dict | None = None) -> list[dict]:
    """`test` evidence records derived from run reports, one per binding of a test (a test bound to several requirements yields a record each, id suffixed with the requirement); add subject_revision and verifier (EV-04) in the producing CI step."""
    reqs, slug = {r.id for r in spec.requirements}, lambda x: re.sub(r"\W+", "-", x).strip("-")
    return [{"id": "ev-" + slug(tid) + (f"-{slug(ref.partition('@')[0])}" if len(refs) > 1 else ""), "requirement_id": ref.partition("@")[0], "requirement_version": ref.partition("@")[2],
             "method": "test", "passed": passed, "provenance": tid, **({"timestamp": ts.get("timestamp")} if ts.get("timestamp") else {}),
             **({"environment": ts.get("hostname")} if ts.get("hostname") else {})}
            for tid, refs, passed, ts, *_ in _report(paths, tmap) for ref in refs if ref.partition("@")[0] in reqs]

_LIFECYCLE = {"draft": "experimental", "specified": "experimental", "verified": "production", "deprecated": "deprecated"}

def export_backstage(spec: Spec, owner: str = "unknown") -> list[dict]:
    """Backstage catalog entities (System, Component, API, Resource) from the spec; owner is required by Backstage but not modeled, so it is a parameter."""
    n = lambda s: re.sub(r"[^A-Za-z0-9_.-]", "-", s)[:63]
    res, api = resolve_capabilities(spec), lambda ref: n(ref.partition("@^")[0])
    meta = lambda name, **extra: {"name": n(name), **extra}
    docs = [{"apiVersion": "backstage.io/v1alpha1", "kind": "System", "metadata": meta(spec.system.id, description=f"v{spec.system.version} {spec.system.status}"), "spec": {"owner": owner}}]
    for c in spec.components:
        labels = {k: v for k, v in (("layer", c.layer), ("domain", c.domain)) if v}
        docs.append({"apiVersion": "backstage.io/v1alpha1", "kind": "Component", "metadata": meta(c.id, description=f"v{c.version} {c.status}", **({"labels": labels} if labels else {})),
                     "spec": {"type": "external" if c.external else "service", "lifecycle": _LIFECYCLE[c.status], "owner": owner, "system": n(spec.system.id),
                              "providesApis": [api(p) for p in c.provides], "consumesApis": [api(r) for r in c.requires],
                              "dependsOn": [f"component:{n(p)}" for p in sorted(set(res.get(c.id, {}).values()))]}})
    caps = {c.id: c for c in spec.capabilities}
    for k in dict.fromkeys(p for c in spec.components for p in [*c.provides, *(r.partition("@^")[0] for r in c.requires)]):
        cap = caps.get(k)
        if cap:
            i = cap.interface
            kind = "asyncapi" if i and i.mode == "async" else "openapi" if i and re.match(r"(GET|POST|PUT|PATCH|DELETE) /", i.operation) else "other"
            definition = yaml.safe_dump({"capability": cap.id, "version": cap.version, "preconditions": cap.preconditions, "postconditions": cap.postconditions,
                                         "invariants": cap.invariants, "failure_modes": cap.failure_modes, **({"interface": i.model_dump(exclude_defaults=True)} if i else {})}, sort_keys=False)
            docs.append({"apiVersion": "backstage.io/v1alpha1", "kind": "API", "metadata": meta(k, description=f"v{cap.version} {cap.status}"),
                         "spec": {"type": kind, "lifecycle": _LIFECYCLE[cap.status], "owner": owner, "system": n(spec.system.id), "definition": definition}})
        else:
            imp = next((x for x in spec.system.imports if x.id == k.partition(":")[0]), None)
            docs.append({"apiVersion": "backstage.io/v1alpha1", "kind": "API", "metadata": meta(k, description=f"imported from {imp.path if imp else '?'}"),
                         "spec": {"type": "other", "lifecycle": "production", "owner": owner, "system": n(spec.system.id),
                                  "definition": f"imported capability {k} pinned at {_import_cap(spec, k)} from {imp.path if imp else '?'}\n"}})
    for d in spec.data_models:
        docs.append({"apiVersion": "backstage.io/v1alpha1", "kind": "Resource", "metadata": meta(d.id, description=f"v{d.version} {d.classification}"),
                     "spec": {"type": "database" if d.namespace or d.storage_role else "dataset", "owner": owner, "system": n(spec.system.id), "dependsOn": [f"resource:{n(x)}" for x in sorted(d.derived_from)]}})
    return docs

def export_structurizr(spec: Spec) -> str:
    """Structurizr DSL workspace: components as containers of the system (external ones as external software systems), requirements as relationships."""
    ident = lambda s: re.sub(r"[^A-Za-z0-9_]", "_", s) if re.match(r"[A-Za-z_]", s) else "c_" + re.sub(r"[^A-Za-z0-9_]", "_", s)
    res, sid = resolve_capabilities(spec), ident(spec.system.id)
    lines = ["workspace {", "    model {", f'        {sid} = softwareSystem "{spec.system.id}" "v{spec.system.version} {spec.system.status}" {{']
    lines += [f'            {ident(c.id)} = container "{c.id}" "v{c.version} {c.status}; provides {", ".join(c.provides) or "-"}" "{c.layer or ""}"' for c in spec.components if not c.external]
    lines.append("        }")
    lines += [f'        {ident(c.id)} = softwareSystem "{c.id}" "v{c.version} {c.status}; provides {", ".join(c.provides) or "-"}" "External"' for c in spec.components if c.external]
    edges = {}
    for c in spec.components:
        for k, p in res.get(c.id, {}).items(): edges.setdefault((c.id, p), []).append(k)
    lines += [f'        {ident(a)} -> {ident(b)} "requires {", ".join(sorted(ks))}"' for (a, b), ks in sorted(edges.items())]
    lines += ["    }", "    views {", f"        container {sid} {{", "            include *", "            autolayout lr", "        }", "        styles {",
              '            element "External" {', "                background #999999", "            }", "        }", "    }", "}"]
    return "\n".join(lines) + "\n"

def change_plan(spec: Spec, target_id: str) -> dict:
    """Delivery plan for a change to target_id: affected components in provider-first waves (parallel within a wave), their slices' bindings, requirements and evidence to revisit."""
    imp, res = impact_analysis(spec, target_id), resolve_capabilities(spec)
    affected, by = set(imp["components"]), {c.id: c for c in spec.components}
    deps = {c: {p for p in res.get(c, {}).values() if p in affected and p != c} for c in affected}
    waves, done = [], set()
    while done != affected:
        waves.append(wave := sorted(c for c in affected - done if deps[c] <= done) or sorted(affected - done)); done |= set(wave)
    return {"target": target_id, "waves": waves,
            "components": {c: {"requires": sorted(res.get(c, {})), "fakes": by[c].fakes, "source_paths": by[c].source_paths, "test_paths": by[c].test_paths} for c in sorted(affected)},
            "requirements": imp["requirements"], "invalidated_evidence": imp["invalidated_evidence"],
            **({"priorities": pri} if (pri := {r.id: r.priority for r in spec.requirements if r.id in imp["requirements"] and r.priority}) else {})}

def check_scope(spec: Spec, component_id: str, changed: list[str], allow: list[str] = ()) -> list[str]:
    """Path-only handoff scope check (no filesystem access): changed files must lie under the component's source/test paths, fakes, owned schemas or allow entries."""
    c = next(x for x in spec.components if x.id == component_id)
    owned = [*c.source_paths, *(t for t in c.test_paths if not _is_selector(t)), *(f for f in c.fakes.values() if not _is_selector(f)),
             *(d.schema_path.partition("#")[0] for d in spec.data_models if d.owner == c.id and d.schema_path), *allow]
    ok, errors = [PurePosixPath(o.replace("\\", "/")) for o in owned], []
    for raw in changed:
        raw, p = raw.strip(), PurePosixPath(raw.strip().replace("\\", "/"))
        if not raw or p.is_absolute() or PureWindowsPath(raw).drive or ".." in p.parts: errors.append(f"scope: unsafe path '{raw}'")
        elif not any(p == o or o in p.parents for o in ok): errors.append(f"scope: '{raw}' is outside component '{c.id}' (source_paths, test_paths, fakes, owned schemas)")
    return errors

def json_schema() -> dict:
    return {"$schema": "https://json-schema.org/draft/2020-12/schema", **Spec.model_json_schema()}

def fragment_json_schema() -> dict:
    return {"$schema": "https://json-schema.org/draft/2020-12/schema", **SpecFragment.model_json_schema()}

def check_isolation(spec: Spec, root: str | Path, timeout: int = 30) -> list[str]:
    """Opt-in execution of trusted repository harnesses and shared real/mock contract suites."""
    root = Path(root).resolve()
    if not root.is_dir(): return [f"isolation: invalid root '{root}'"]
    errors = []
    def resolve(raw: str):
        p = PurePosixPath(raw.replace("\\\\", "/"))
        if not raw or p.is_absolute() or PureWindowsPath(raw).drive or ".." in p.parts:
            return None
        dest = (root / p).resolve()
        return dest if dest.is_relative_to(root) and dest.is_file() else None
    def run(command, label, mode, component, capability=None, mock_path=None):
        if not command or not all(isinstance(v, str) and v.strip() and "\\x00" not in v for v in command):
            errors.append(f"isolation: {label}: missing or invalid argv"); return
        if any(".." in PurePosixPath(v.replace("\\\\", "/")).parts for v in command):
            errors.append(f"isolation: {label}: unsafe argv"); return
        env = {"PATH": os.environ.get("PATH", ""), "PYTHONPATH": str(root),
               "SYSTEM_SPEC_MODE": mode, "SYSTEM_SPEC_COMPONENT": component}
        if capability: env["SYSTEM_SPEC_CAPABILITY"] = capability
        if mock_path: env["SYSTEM_SPEC_MOCK"] = str(mock_path)
        try:
            result = subprocess.run(command, cwd=root, env=env, timeout=timeout, capture_output=True, text=True, check=False)
            if result.returncode:
                output = (result.stderr or result.stdout).strip()[-1200:]
                errors.append(f"isolation: {label}: exit {result.returncode}: {output}")
        except (OSError, subprocess.TimeoutExpired) as exc:
            errors.append(f"isolation: {label}: {exc}")
    for component in spec.components:
        if component.external: continue
        if not component.standalone_harness:
            errors.append(f"isolation: {component.id}: missing standalone_harness")
        for required in component.requires:
            cap = required.partition("@^")[0]
            path = component.fakes.get(cap)
            if not path or not resolve(path):
                errors.append(f"isolation: {component.id}: missing or invalid dependency substitute for '{cap}'")
        if component.standalone_harness:
            run(component.standalone_harness, f"{component.id} standalone", "standalone", component.id)
        extra = set(component.provided_mocks) - set(component.provides)
        for cap in sorted(extra):
            errors.append(f"isolation: {component.id}: mock of undeclared provided capability '{cap}'")
        for cap in component.provides:
            binding = component.provided_mocks.get(cap)
            if binding is None:
                errors.append(f"isolation: {component.id}: missing provided mock for '{cap}'"); continue
            path = resolve(binding.path)
            if path is None:
                errors.append(f"isolation: {component.id}/{cap}: invalid mock path '{binding.path}'"); continue
            if not binding.contract_suite:
                errors.append(f"isolation: {component.id}/{cap}: missing contract_suite"); continue
            for mode in ("real", "mock"):
                run(binding.contract_suite, f"{component.id}/{cap} {mode} contract",
                    mode, component.id, cap, path)
    return errors

def _crlf_matches_lf_pin(stream: io.BufferedReader, digest: str) -> bool:
    normalized = hashlib.sha256()
    decoder = codecs.getincrementaldecoder("utf-8")()
    has_crlf = False
    pending = b""
    try:
        stream.seek(0)
        while chunk := stream.read(64 * 1024):
            if re.search(rb"[\x00-\x08\x0e-\x1f\x7f]", chunk):
                return False
            decoder.decode(chunk)
            chunk = pending + chunk
            pending = b""
            if chunk.endswith(b"\r"):
                chunk, pending = chunk[:-1], b"\r"
            has_crlf = has_crlf or b"\r\n" in chunk
            normalized.update(chunk.replace(b"\r\n", b"\n"))
        decoder.decode(b"", final=True)
    except (OSError, UnicodeDecodeError):
        return False
    normalized.update(pending)
    return has_crlf and normalized.hexdigest() == digest

def check_artifacts(spec: Spec, root: str | Path, stale: list[dict] | None = None, test_names: bool = False) -> list[str]:
    """Optional local integrity checks; never execute artifacts or infer semantic correctness.
    An evidence record's hash mismatch names the record. A subject_bindings hash mismatch names the subject and the requirements and evidence it backs (appended to `stale` as {subject, path, requirements, evidence}).
    With test_names, `test` evidence whose provenance is `<file>::<name>` for an existing file must find the last `::` segment (without a `[params]` suffix) in the file as a whole identifier (textual, language-neutral)."""
    root, errors = Path(root).resolve(), []
    if not root.is_dir(): return [f"artifacts: repository root is not a directory: {root}"]
    def check(raw, digest=None, file=False, subj=None, ev=None):
        path = Path(raw.replace("\\", "/"))
        if not raw or path.is_absolute() or PureWindowsPath(raw).drive or ".." in path.parts:
            errors.append(f"artifacts: unsafe path '{raw}'"); return
        try:
            target = (root / path).resolve()
            if not target.is_relative_to(root):
                errors.append(f"artifacts: unsafe path '{raw}'"); return
            if not target.exists() or (file and not target.is_file()):
                errors.append(f"artifacts: missing file/path '{raw}'"); return
            if digest is not None:
                if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
                    errors.append(f"artifacts: invalid SHA-256 for '{raw}'"); return
                with target.open("rb") as f:
                    actual = hashlib.file_digest(f, "sha256").hexdigest()
                    crlf_mismatch = actual != digest and _crlf_matches_lf_pin(f, digest)
                if actual != digest:
                    reqs = [q.id for q in _active(spec) if q.target == subj] if subj else []
                    evs = [e.id for e in spec.evidence if subj and e.id not in _superseded(spec) and (e.subject_id or next((q.target for q in spec.requirements if q.id == e.requirement_id), None)) == subj]
                    if subj and stale is not None: stale.append({"subject": subj, "path": raw, "requirements": reqs, "evidence": evs})
                    errors.append(f"artifacts: hash mismatch for '{raw}'" + (f" (evidence '{ev}')" if ev else "") + (f" (subject_bindings.{subj})" + (": " + "; ".join(b) if (b := [f"stale {k} {', '.join(v)}" for k, v in (("requirements", reqs), ("evidence", evs)) if v]) else "") if subj else ""))
                    if crlf_mismatch:
                        errors[-1] += " (CRLF checkout bytes differ from the LF pin. Check Git line-ending settings.)"
        except (OSError, ValueError): errors.append(f"artifacts: cannot inspect '{raw}'")
    for c in spec.components:
        for path in c.source_paths + [t for t in c.test_paths if not _is_selector(t)]: check(path)
        for path in c.fakes.values():
            if not _is_selector(path): check(path, file=True)
    for d in spec.data_models:
        if d.schema_path: check(d.schema_path.partition("#")[0], file=True)
    for subj, b in spec.subject_bindings.items():
        for path, digest in b.artifacts.items(): check(path, digest, file=True, subj=subj)
    for r in [r for v in spec.views for r in v.references] + [r for x in spec.experiences for r in x.references]: check(r.path, r.sha256, file=True)
    for e in spec.evidence:
        if e.id not in _superseded(spec):
            if e.provenance:
                prov_file = e.provenance.partition("::")[0].strip()
                if (root / prov_file).exists() or Path(prov_file).suffix:
                    check(prov_file, file=True)
                    if test_names and e.method == "test" and "::" in e.provenance and (f := root / prov_file).is_file() and f.resolve().is_relative_to(root):
                        name = re.sub(r"\[.*\]$", "", e.provenance.rpartition("::")[2].strip())
                        try: text = f.read_text(encoding="utf-8", errors="replace")
                        except OSError: text = None
                        word = lambda x, pre="": rf"(?<!\w){pre}{re.escape(x)}(?!\w)"
                        decl, pos, lost = {".rs": r"mod\s+", ".py": r"class\s+"}.get(f.suffix, ""), 0, None
                        for m in [x.strip() for x in e.provenance.split("::")[1:-1]] if text is not None else []:
                            if not (hit := re.compile(word(m, decl)).search(text, pos)): lost = m; break
                            pos = hit.end()
                        if lost: errors.append(f"artifacts: evidence '{e.id}' cites {'module' if decl.startswith('mod') else 'class' if decl else 'scope'} '{lost}', not declared in {prov_file}")
                        elif name and text is not None and not re.search(word(name), text): errors.append(f"artifacts: evidence '{e.id}' cites '{name}', not found in {prov_file}")
            for path, digest in e.artifacts.items(): check(path, digest, file=True, ev=e.id)
    return errors

def bind_subjects(spec: Spec, root: str | Path, revision: str, subjects: list[str] = (), includes: list[str] = ()) -> dict:
    """`subject_bindings` entries (the only part of the result that is spec content), and the refreshed digests to apply by hand: `evidence_artifacts` (a record's own `artifacts`) and `run_artifacts` (a `runs` entry's, which its records inherit, so they are not repeated per record), for those subjects' evidence, for subjects (default: every bound subject): the tracked files (`git ls-files`, optionally matching include globs) under the provider component's `source_paths`, hashed from the working tree. Raises ValueError unless those files equal `revision`, so a binding always describes a real revision."""
    root = Path(root).resolve()
    git = lambda *a: subprocess.run(["git", *a], cwd=root, capture_output=True, text=True, timeout=60, check=False)
    vers, own, reqs = {x.id: x.version for x in [spec.system, *spec.capabilities, *spec.components, *spec.data_models]}, _owner(spec), {r.id: r for r in spec.requirements}
    if git("rev-parse", "--verify", "--quiet", revision + "^{commit}").returncode: raise ValueError(f"revision '{revision}' is not a commit in '{root}'")
    out, digest = {}, lambda f: hashlib.sha256((root / f).read_bytes()).hexdigest()
    for subj in subjects or list(spec.subject_bindings):
        comp = next((c for c in spec.components if c.id == own.get(subj)), None)
        if subj not in vers or comp is None or comp.external: raise ValueError(f"unknown subject '{subj}', or no internal provider component")
        srcs = [p for p in comp.source_paths if not _is_selector(p)]
        if not srcs or any(Path(p).is_absolute() or ".." in Path(p).parts or p.startswith("-") for p in srcs): raise ValueError(f"subject '{subj}': provider '{comp.id}' has no safe source_paths")
        files = [f for f in git("ls-files", "-z", "--", *srcs).stdout.split("\0") if f and (not includes or any(fnmatch.fnmatch(f, g) or fnmatch.fnmatch(Path(f).name, g) for g in includes))]
        if not files: raise ValueError(f"subject '{subj}': no tracked files under {srcs}" + (f" match {list(includes)}" if includes else ""))
        if (d := git("diff", "--quiet", revision, "--", *files)).returncode: raise ValueError(f"subject '{subj}': files differ from revision '{revision}'" if d.returncode == 1 else f"git diff failed: {d.stderr.strip()}")
        out[subj] = {"version": spec.subject_bindings[subj].version if subj in spec.subject_bindings else vers[subj], "revision": revision, "artifacts": {f: digest(f) for f in sorted(files)}}
    runs, ok = {r.id: r for r in spec.runs}, lambda p: (root / p).is_file()
    cov = [e for e in spec.evidence if e.artifacts and e.id not in _superseded(spec) and (e.subject_id or (reqs[e.requirement_id].target if e.requirement_id in reqs else None)) in out]
    inherited = lambda e: set(runs[e.run].artifacts) if e.run in runs else set()  # on load a record takes its run's artifacts; their digests belong to the run
    evs = {e.id: d for e in cov if (d := {p: digest(p) for p in e.artifacts if p not in inherited(e) and ok(p)})}
    rns = {r: d for r in sorted({e.run for e in cov if e.run in runs}) if (d := {p: digest(p) for p in runs[r].artifacts if ok(p)})}
    return {"subject_bindings": out, **({"evidence_artifacts": evs} if evs else {}), **({"run_artifacts": rns} if rns else {})}

def _is_selector(ref: str) -> bool: return "::" in ref

def _under_tests(ref: str, test_paths: list[str]) -> bool:
    """True if a provenance/fake reference lies under a path entry, or matches a selector entry (`tool::selector`, exact or followed by `::`)."""
    f = PurePosixPath(ref.partition("::")[0].strip().replace("\\", "/"))
    return any(ref == t or ref.startswith(t + "::") if _is_selector(t) else f == PurePosixPath(t) or PurePosixPath(t) in f.parents for t in test_paths)

_JS_EXT = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs")
_JS_IMPORT = re.compile(r"""\b(?:import|export)\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)|\bimport\(\s*['"]([^'"]+)['"]\s*\)""")

def _js_specifiers(text: str) -> list[str]:
    """Module specifiers of import/export-from/require/dynamic import (comments stripped; heuristic, no JS parser)."""
    text = "\n".join(l for l in re.sub(r"/\*.*?\*/", "", text, flags=re.S).splitlines() if not l.lstrip().startswith("//"))
    return [next(g for g in m.groups() if g) for m in _JS_IMPORT.finditer(text)]

def check_drift(spec: Spec, root: str | Path, deps: str | Path | None = None, ownership: bool = False, ignore: list[str] = (), others: dict[str, Spec] | None = None, label: str = "", forbids_dev: bool = False) -> dict[str, list[str]]:
    """Optional static drift checks (parse only, never execute): Python import and Cargo edges vs requires/provides/bindings, JSON Schema properties and Modelable (.mdl) field names vs model fields
    (`schema_path#fragment` names the type: a JSON Pointer or a .mdl type name; system.field_naming normalized compares names case- and separator-insensitively).
    deps: language-neutral dependency graph (YAML/JSON `packages: [{name, path}]`, `edges: [{from, to, kind: normal|dev|build}]`) checked like source imports, for any language.
    ownership: also an error when a package (a `--deps` package, or a Cargo.toml `[package]` / package.json with a name under root) belongs to no, or to several, internal components by `source_paths` (a path only under `test_paths` is not ownership); `ignore` globs (matched against the package's path or name) exempt spikes and fixtures; a component's `source_paths` entry inside a package that others own (overlapping ownership) or that `ignore` exempts (a claim on an ignored package; an exempted root package, `.`, covers only its own directory, so plain directories such as `models/` stay claimable) is an error too; `others` (label -> Spec) are the other specs describing the same repository: a package is owned when a component of any of them owns it, an error when components of several specs (or one) do, and components are then named `label:id` (`label` is this spec's).
    Layer forbids: a dependency named by a component's own code that matches a glob of its layer's `forbids` is an error, in-root or third-party: Cargo [dependencies], [build-dependencies] and target-specific ones (by package name), package.json dependencies,
    Python imports (full module name or its top-level package) and --deps edges; dev-dependencies and test files only with `forbids_dev`; transitive dependencies are not followed.
    Unchecked: test selectors, components without source_paths, external components' own sources, runtime-mediated (via) edges, in-root import/path-dependency targets owned by no component."""
    root, errors, unchecked = Path(root).resolve(), [], []
    def inside(raw):
        p = Path(raw.replace("\\", "/"))
        if not raw or p.is_absolute() or PureWindowsPath(raw).drive or ".." in p.parts: return None
        t = (root / p).resolve()
        return t if t.is_relative_to(root) else None
    rel = lambda f: f.relative_to(root).as_posix()
    unchecked += [f"{c.id}: test selector '{t}'" for c in spec.components for t in c.test_paths if _is_selector(t)]
    unchecked += [f"{c.id}: no source_paths" for c in spec.components if not c.source_paths]
    unchecked += [f"{c.id}: external, own sources not scanned" for c in spec.components if c.external and c.source_paths]
    unchecked += [f"{c.id}: '{k}' via '{v}' (runtime-mediated)" for c in spec.components for k, v in _via(c).items()]
    paths = {c.id: [t for r in c.source_paths + [x for x in c.test_paths if not _is_selector(x)] if (t := inside(r))] for c in spec.components}
    tests = {c.id: [t for r in c.test_paths if not _is_selector(r) and (t := inside(r))] for c in spec.components}
    def owner(f):
        hits = [(len(t.parts), c) for c, ts in paths.items() for t in ts if f == t or t in f.parents]
        return max(hits)[1] if hits else None
    def find(base, parts):
        for n in range(len(parts), 0, -1):
            t = base.joinpath(*parts[:n])
            for f in (t.with_name(t.name + ".py"), t / "__init__.py"):
                if f.is_file() and f.resolve().is_relative_to(root): return f.resolve()
    provides, allowed = {c.id: set(c.provides) for c in spec.components}, {c.id: {r.partition("@^")[0] for r in c.requires} | set(c.bindings.values()) for c in spec.components}
    seen = set()
    def forbid(c, names, is_test, src, verb):
        if is_test and not forbids_dev: return
        for g in (lay.forbids if (lay := spec.system.layer(c.layer)) else ()):
            if (n := next((n for n in names if fnmatch.fnmatch(n, g)), None)) and (c.id, n, src, is_test) not in seen:
                seen.add((c.id, n, src, is_test)); errors.append(f"drift: {'tests of' if is_test else 'component'} '{c.id}' (layer {c.layer}) {verb} '{n}' forbidden in layer '{c.layer}'{f' by {g!r}' if g != n else ''} ({src})")
    tallowed = {c.id: {r.partition("@^")[0] for r in c.test_requires} for c in spec.components}
    capdef = {x.id: x for x in spec.capabilities}
    ports = {}  # (provider, defining consumer) -> contract paths the provider may import
    for c in spec.components:
        for k in c.provides:
            if (x := capdef.get(k)) and x.defined_by: ports.setdefault((c.id, x.defined_by), []).extend(t for p in x.contract_paths if (t := inside(p)))
    def edge(c, other, is_test, src, dst, what, verb, at=None):
        if other and at and any(at == t or t in at.parents for t in ports.get((c.id, other), ())): return  # the provider implements a port its consumer defines
        if not other and dst and (c.id, dst) not in seen:
            seen.add((c.id, dst)); unchecked.append(f"{c.id}: '{dst}' not owned by any component")
        if other and other != c.id and (c.id, other, is_test) not in seen:
            seen.add((c.id, other, is_test))
            if is_test and c.test_scope == "unit": errors.append(f"drift: tests of '{c.id}' {verb} '{other}' ({src} -> {dst}); use a fake from fakes instead")
            elif not ((ok := allowed[c.id] | (tallowed[c.id] if is_test else set())) & provides[other] or other in ok):
                errors.append(f"drift: {'tests of' if is_test else 'component'} '{c.id}' {verb if is_test else what} '{other}' ({src} -> {dst}) without a required capability or binding provided by '{other}'")
    for c in spec.components:
        if c.external: continue
        files = [f for t in paths[c.id] for f in ([t] if t.is_file() else sorted(t.rglob("*.py"))) if f.suffix == ".py" and f.resolve().is_relative_to(root)]
        for f in files:
            try: tree = ast.parse(f.read_text(encoding="utf-8"))
            except (OSError, SyntaxError, ValueError): errors.append(f"drift: cannot parse '{rel(f)}'"); continue
            is_test = any(f.resolve() == t or t in f.resolve().parents for t in tests[c.id])
            for n in ast.walk(tree):
                for mod in ([a.name for a in n.names] if isinstance(n, ast.Import) else [n.module] if isinstance(n, ast.ImportFrom) and n.module and not n.level else []):
                    forbid(c, [mod, mod.split(".")[0]], is_test, rel(f), "imports")
                if isinstance(n, ast.Import): cands = [(b, a.name.split(".")) for a in n.names for b in (root, root / "src")]
                elif isinstance(n, ast.ImportFrom):
                    mod = n.module.split(".") if n.module else []
                    bases = [f.parent.joinpath(*[".."] * (n.level - 1))] if n.level else [root, root / "src"]
                    cands = [(b, mod + x) for b in bases for x in ([], *[[a.name] for a in n.names])]
                else: continue
                for base, parts in cands:
                    target = find(base.resolve(), [p for p in parts if p != ".."]) if parts else None
                    other = target and owner(target)
                    edge(c, other, is_test, rel(f), target and rel(target), "imports", "import", target)
        ws = {}
        if (root / "Cargo.toml").is_file():
            try: ws = tomllib.loads((root / "Cargo.toml").read_text(encoding="utf-8")).get("workspace", {}).get("dependencies", {})
            except (OSError, ValueError): pass
        for manifest in sorted({m for t in paths[c.id] if t.is_dir() for m in t.rglob("Cargo.toml") if "target" not in m.relative_to(t).parts}):
            try: toml = tomllib.loads(manifest.read_text(encoding="utf-8"))
            except (OSError, ValueError): errors.append(f"drift: cannot parse '{rel(manifest)}'"); continue
            for section, is_test in (("dependencies", False), ("build-dependencies", False), ("dev-dependencies", True)):
                for t in [toml, *(x for x in (toml.get("target") or {}).values() if isinstance(x, dict))]:
                    for name, dep in (t.get(section) or {}).items():
                        d0 = ws.get(name) if isinstance(dep, dict) and dep.get("workspace") else dep
                        forbid(c, [d0.get("package", name) if isinstance(d0, dict) else name], is_test, rel(manifest), "depends on")
                for name, dep in toml.get(section, {}).items():
                    if isinstance(dep, dict) and dep.get("workspace"): dep = ws.get(name)
                    if isinstance(dep, dict) and isinstance(dep.get("path"), str):
                        base = root if dep is ws.get(name) else manifest.parent
                        target = (base / dep["path"]).resolve()
                        if target.is_relative_to(root) and not (is_test and (c.id, owner(target), False) in seen):
                            edge(c, owner(target), is_test, rel(manifest), rel(target), "depends on", "depend on", target)
    pkgs = {}
    for ts in paths.values():
        for t in ts:
            for pj in ([t] if t.name == "package.json" else sorted(t.rglob("package.json")) if t.is_dir() else []):
                if "node_modules" in pj.parts: continue
                try: pkgs[json.loads(pj.read_text(encoding="utf-8"))["name"]] = pj.parent.resolve()
                except (OSError, ValueError, KeyError, TypeError): pass
    for c in spec.components:
        if c.external or not (spec.system.layer(c.layer) and spec.system.layer(c.layer).forbids): continue
        for pj in sorted({p for t in paths[c.id] for p in ([t] if t.name == "package.json" else t.rglob("package.json") if t.is_dir() else []) if "node_modules" not in p.parts}):
            try: doc = json.loads(pj.read_text(encoding="utf-8"))
            except (OSError, ValueError): continue
            for sec, is_test in (("dependencies", False), ("peerDependencies", False), ("optionalDependencies", False), ("devDependencies", True)):
                for n in doc[sec] if isinstance(doc, dict) and isinstance(doc.get(sec), dict) else (): forbid(c, [n], is_test, rel(pj), "depends on")
    def js_find(base, name):
        t = base / name
        for f in (t, *(t.with_name(t.name + e) for e in _JS_EXT), *(t / f"index{e}" for e in _JS_EXT)):
            if f.is_file() and f.resolve().is_relative_to(root): return f.resolve()
    for c in spec.components:
        if c.external: continue
        for f in sorted({f for t in paths[c.id] for f in ([t] if t.is_file() else t.rglob("*")) if f.suffix in _JS_EXT and "node_modules" not in f.parts and f.is_file() and f.resolve().is_relative_to(root)}):
            try: specs = _js_specifiers(f.read_text(encoding="utf-8"))
            except (OSError, ValueError): errors.append(f"drift: cannot parse '{rel(f)}'"); continue
            is_test = any(f.resolve() == t or t in f.resolve().parents for t in tests[c.id])
            for sp in specs:
                target = None
                if sp.startswith("."): target = js_find(f.parent, sp)
                elif (pn := max((n for n in pkgs if sp == n or sp.startswith(n + "/")), key=len, default=None)):
                    sub_ = sp[len(pn):].lstrip("/")
                    target = (js_find(pkgs[pn], sub_) if sub_ else None) or pkgs[pn]
                if target: edge(c, owner(target), is_test, rel(f), rel(target), "imports", "import", target)
    if deps:
        try:
            g = yaml.safe_load(Path(deps).read_text(encoding="utf-8")) or {}
            by = {p["name"]: p["path"] for p in g.get("packages", [])}
            edges = [(e["from"], e["to"], e.get("kind", "normal")) for e in g.get("edges", [])]
            if not all(isinstance(x, str) for x in [*by, *by.values(), *(y for e in edges for y in e)]) or {k for *_, k in edges} - {"normal", "dev", "build"}: raise ValueError("bad types or kind")
        except (OSError, ValueError, KeyError, TypeError, AttributeError, yaml.YAMLError) as e: errors.append(f"drift: cannot read dependency graph '{deps}': {e}"); by, edges = {}, []
        comp = {n: owner(t) if (t := inside(p)) else None for n, p in by.items()}
        unchecked += [f"package '{n}' ({by[n]}) not owned by any component" for n, c in sorted(comp.items()) if not c]
        unchecked += [f"edge '{a}' -> '{b}' names an unknown package" for a, b, _ in edges if a not in by or b not in by]
        cs = {c.id: c for c in spec.components}
        for a, b, k in sorted(edges):
            if comp.get(a) and not cs[comp[a]].external: forbid(cs[comp[a]], [b], k == "dev", f"{a} -> {b}", "depends on")
        for dev in (False, True):
            for a, b, k in sorted(edges):
                if (k == "dev") == dev and comp.get(a) and comp.get(b) and not cs[comp[a]].external and not (dev and (comp[a], comp[b], False) in seen):
                    edge(cs[comp[a]], comp[b], dev, a, b, "depends on", "depend on", inside(by[b]))
    if ownership:
        pk = {(t := inside(p)) and rel(t) or p: n for n, p in by.items()} if deps else {}
        for f in _tree_files(root, root):
            try:
                if f.name == "Cargo.toml": name = (tomllib.loads(f.read_text(encoding="utf-8")).get("package") or {}).get("name")
                elif f.name == "package.json": name = json.loads(f.read_text(encoding="utf-8")).get("name")
                else: continue
            except (OSError, ValueError, AttributeError): continue
            if isinstance(name, str): pk.setdefault(rel(f.parent) or ".", name)
        owners = [(f"{lb}:{c.id}" if others else c.id, c) for lb, sp in {label: spec, **(others or {})}.items() for c in sp.components if not c.external]
        pkg = {}  # package path -> (name, resolved dir, owners or None when ignored)
        for p, n in sorted(pk.items()):
            d = (root / p).resolve()
            if any(fnmatch.fnmatch(p, g) or fnmatch.fnmatch(n, g) for g in ignore): pkg[p] = (n, d, None); continue
            hits = [(len(t.parts), o) for o, x in owners for r in x.source_paths if (t := inside(r)) and (d == t or t in d.parents)]
            top = sorted({o for k, o in hits if k == max(k for k, _ in hits)}) if hits else []
            tp = sorted({o for o, x in owners for r in x.test_paths if not _is_selector(r) and (t := inside(r)) and (d == t or t in d.parents)})
            if not top: errors.append(f"drift: package '{n}' ({p}) is owned by no component; add its path to the source_paths of one of: {', '.join(o for o, _ in owners)}" + (f" (it appears only in the test_paths of: {', '.join(tp)}; test_paths do not confer ownership)" if tp else ""))
            elif len(top) > 1: errors.append(f"drift: package '{n}' ({p}) is owned by several components: {', '.join(top)}")
            pkg[p] = (n, d, top)
        for o, x in owners:  # a source path inside a package belongs to that package's owners (or is a claim on an ignored one)
            for r in x.source_paths:
                if not (t := inside(r)): continue
                inner = [(len(d.parts), p) for p, (_, d, top) in pkg.items() if t == d or d in t.parents and not (top is None and p == ".")]  # an exempted root package covers its own directory only
                if not inner: continue
                n, _, top = pkg[max(inner)[1]]; p = max(inner)[1]
                if top is None: errors.append(f"drift: source path '{r}' of '{o}' lies inside package '{n}' ({p}), which --ownership-ignore exempts: a claim on an ignored package")
                elif top and o not in top: errors.append(f"drift: source path '{r}' of '{o}' lies inside package '{n}' ({p}), owned by {', '.join(top)}: overlapping ownership")
    key = _norm if spec.system.field_naming == "normalized" else str
    for d in spec.data_models:
        if not d.schema_path: continue
        file, _, frag = d.schema_path.partition("#")
        t = inside(file)
        if t is None or not t.is_file(): errors.append(f"drift: cannot read schema '{d.schema_path}' for '{d.id}'"); continue
        if t.suffix not in (".json", ".mdl"): unchecked.append(f"{d.id}: schema '{d.schema_path}' ({t.suffix or 'no extension'} is not compared)"); continue
        try: props, where = _mdl_fields(t.read_text(encoding="utf-8"), frag, d.id)[::2] if t.suffix == ".mdl" else _json_props(json.loads(t.read_text(encoding="utf-8")), frag)
        except (OSError, ValueError) as e: errors.append(f"drift: schema '{d.schema_path}' for '{d.id}': {e}"); continue
        if props is None: unchecked.append(f"{d.id}: schema '{d.schema_path}' {where}"); continue
        mine, theirs = {key(f): f for f in d.fields}, {key(p): p for p in props}
        if missing := sorted(mine[k] for k in set(mine) - set(theirs)): errors.append(f"drift: fields of '{d.id}' missing from schema '{d.schema_path}': {', '.join(missing)}")
        if extra := sorted(theirs[k] for k in set(theirs) - set(mine)): errors.append(f"drift: properties of schema '{d.schema_path}' undeclared in model '{d.id}': {', '.join(extra)}")
    return {"errors": errors, "unchecked": unchecked}

def _norm(name: str) -> str:
    """Case- and separator-insensitive name: cart_id, cartId, CartId and cart-id compare equal."""
    return re.sub(r"[\W_]", "", name).lower()

def _json_props(doc, pointer: str) -> tuple[list[str], str]:
    """Property names at a JSON Pointer ('' is the document root); ValueError when the pointer does not resolve or there are no properties."""
    node = doc
    for part in [p.replace("~1", "/").replace("~0", "~") for p in pointer.split("/")[1:]] if pointer else []:
        node = node.get(part) if isinstance(node, dict) else node[int(part)] if isinstance(node, list) and part.isdigit() and int(part) < len(node) else None
        if node is None: raise ValueError(f"'#{pointer}' does not resolve")
    if not isinstance(node, dict) or not isinstance(node.get("properties"), dict): raise ValueError(f"no properties at '#{pointer}'" if pointer else "no top-level properties")
    return list(node["properties"]), ""

_MDL_TYPE = re.compile(r"\b(aggregate|entity|event|value|record|projection)\s+(\w+)[^{;]*\{")

def _mdl_fields(text: str, name: str, model_id: str) -> tuple[list[str] | None, list[str], str]:
    """Field names and `@key` fields of a Modelable type, parsed by name only (`name:`, `name?:`, `@key name:`, projection `name <-`; string literals and comments ignored; no type checking, no modelable tool): the type `name`,
    else the one whose name matches the data model ID (normalized), else the only type; (None, [], reason) when none is chosen. ValueError when `name` is missing."""
    text = re.sub(r'"(?:\\.|[^"\\])*"|//[^\n]*|/\*.*?\*/', lambda m: '""' if m[0][0] == '"' else "", text, flags=re.S)  # strings first: keywords and // inside them don't count
    types = {}
    for m in _MDL_TYPE.finditer(text):
        depth, start = 1, m.end()
        parts = []
        for i in range(start, len(text)):
            if text[i] not in "{}": continue
            if depth == 1: parts.append(text[start:i])
            depth += 1 if text[i] == "{" else -1
            if depth == 0: break
            if depth == 1: start = i + 1
        else:
            if depth == 1: parts.append(text[start:])
        body = re.sub(r'"[^"]*"|\([^()]*\)', "", " ".join(parts))
        types.setdefault(m[2], (re.findall(r"(?<![\w:.@])([A-Za-z_]\w*)\s*\??\s*(?::(?!:)|<-)", body), re.findall(r"@key\s+([A-Za-z_]\w*)", body)))
    if name and name not in types: raise ValueError(f"no type '{name}' (found: {', '.join(types) or 'none'})")
    pick = [name] if name else [t for t in types if _norm(t) == _norm(model_id)] or (list(types) if len(types) == 1 else [])
    return (*types[pick[0]], "") if pick else (None, [], f"names no type and holds {len(types)}; add '#<Type>'")

def schema_keys(spec: Spec, root: str | Path) -> tuple[dict[str, set[str]], dict[str, str]]:
    """Normalized `@key` fields per data model whose `schema_path` is a `.mdl` type under root, and {model: reason} for `.mdl` schemas that could not be read; other formats are left out."""
    out, bad, base = {}, {}, Path(root).resolve()
    for d in spec.data_models:
        file, _, frag = (d.schema_path or "").partition("#"); t = (base / file).resolve()
        if Path(file).suffix != ".mdl": continue
        if not t.is_relative_to(base) or not t.is_file(): bad[d.id] = f"no file '{file}' under {root}"; continue
        try: out[d.id] = {_norm(k) for k in _mdl_fields(t.read_text(encoding="utf-8"), frag, d.id)[1]}
        except (OSError, ValueError) as e: bad[d.id] = str(e)
    return out, bad

def check_access(spec: Spec, path: str | Path) -> list[str]:
    """Language-neutral resource-access graph (YAML/JSON `access: [{component, resource, mode: read|write}]`, produced by project tooling: database grants, query logs, file-access traces, eBPF captures).
    `resource` matches the data models whose `namespace` or `storage_role` equals it or is a glob matching it. Reported: access by a component other than every matching model's owner
    (a capability or binding to the owner does not excuse direct access), access to a resource no data model declares, and unknown components."""
    try:
        g = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
        rows = [(x["component"], x["resource"], x.get("mode", "read")) for x in g.get("access", [])]
        if not all(isinstance(v, str) for r in rows for v in r) or {m for *_, m in rows} - {"read", "write"}: raise ValueError("bad types or mode")
    except (OSError, ValueError, KeyError, TypeError, AttributeError, yaml.YAMLError) as e: return [f"access: cannot read access graph '{path}': {e}"]
    comps, out = {c.id for c in spec.components}, []
    for c, res, mode in sorted(set(rows)):
        if c not in comps: out.append(f"access: unknown component '{c}' {mode}s '{res}'"); continue
        owners = sorted({d.owner for d in spec.data_models for v in (d.namespace, d.storage_role) if v and (v == res or fnmatch.fnmatch(res, v))})
        if not owners: out.append(f"access: component '{c}' {mode}s '{res}', which no data model declares (namespace or storage_role)")
        elif c not in owners: out.append(f"access: component '{c}' {mode}s '{res}' owned by {', '.join(repr(o) for o in owners)}")
    return out

class IncludeError(Exception): pass

def _merge_includes(path: Path, data: dict) -> dict:
    base, patterns = path.parent.resolve(), data["include"]
    if not isinstance(patterns, list) or not all(isinstance(p, str) for p in patterns): raise IncludeError("include must be a list of strings")
    out, seen = {k: (list(v) if isinstance(v, list) else dict(v) if isinstance(v, dict) else v) for k, v in data.items()}, {path.resolve()}
    out["include"] = []
    for pat in patterns:
        p = Path(pat.replace("\\", "/"))
        if not pat or p.is_absolute() or PurePosixPath(p.as_posix()).is_absolute() or PureWindowsPath(pat).drive or ".." in p.parts: raise IncludeError(f"include: unsafe pattern '{pat}'")
        files = sorted(f for f in base.glob(p.as_posix()) if f.is_file())
        if not files and not any(ch in pat for ch in "*?["): raise IncludeError(f"include: missing file '{pat}'")
        for f in files:
            if not f.resolve().is_relative_to(base): raise IncludeError(f"include: '{pat}' resolves outside the spec directory")
            if f.resolve() in seen: continue
            seen.add(f.resolve()); name = f.relative_to(base).as_posix()
            try: frag = SpecFragment.model_validate(yaml.safe_load(f.read_text(encoding="utf-8")) or {})
            except (OSError, yaml.YAMLError, ValidationError) as e: raise IncludeError(f"{name}: {e}") from e
            for k in SpecFragment.model_fields:
                v = getattr(frag, k)
                if isinstance(v, list): out[k] = out.get(k, []) + [x.model_dump() for x in v]
                elif isinstance(v, dict):
                    dup = sorted(set(out.get(k, {})) & set(v))
                    if dup: raise IncludeError(f"{name}: duplicate {k} {dup}")
                    out[k] = {**out.get(k, {}), **{i: x.model_dump() for i, x in v.items()}}
    return out

def load_spec(path: str | Path) -> Spec:
    path = Path(path); data = yaml.safe_load(path.read_text(encoding="utf-8"))
    if isinstance(data, dict) and data.get("include"): data = _merge_includes(path, data)
    return Spec.model_validate(data)

def package_version(dist_name: str = "system-spec-ref") -> str:
    try:
        from importlib.metadata import version as _dist_version
        return _dist_version(dist_name)
    except Exception:
        return "0.0.0+unknown"

def main(argv: list[str] | None = None, default_spec: str | Path | None = None, version: str | None = None) -> int:
    ap = argparse.ArgumentParser(description="Validate system specifications against the metamodel.")
    ap.add_argument("spec", nargs="?", default=default_spec or Path(__file__).parent / "example.yaml")
    ap.add_argument("--schema", action="store_true", help="print JSON Schema (committed as schema.json)")
    ap.add_argument("--fragment-schema", action="store_true", help="print JSON Schema for include fragments (committed as fragment.schema.json)")
    ap.add_argument("--stage", choices=STAGES, help="validation stage (default: release); with --check-* the stage runs only when --stage or --compat is given, otherwise just the checks")
    ap.add_argument("--compat", metavar="OLD", help="check compatibility of OLD spec's capabilities and data models with spec, and report architecture changes; 'git:REV' reads the spec (and the include fragments of its directory) at git revision REV")
    ap.add_argument("--compat-architecture", choices=["notes", "strict"], default="notes", help="with --compat: architecture changes (added Domain.uses, moved components, new cross-domain dependencies, new architecture waivers) are notes (default) or errors (strict)")
    ap.add_argument("--max-cross-domain", metavar="N", type=int, help="fail when the spec has more than N cross-domain dependencies (a ratchet for projects that keep no old spec)")
    ap.add_argument("--impact", metavar="ID", help="change-impact analysis for ID")
    ap.add_argument("--impact-paths", nargs="+", metavar="PATH", help="change-impact analysis for changed repository paths ('-' reads newline-separated paths from stdin, e.g. git diff --name-only): affected components, invalidated evidence, tests to run, unmapped paths")
    ap.add_argument("--evidence-report", action="store_true", help="per requirement version: verified, failing, uncovered, blanket and skipped evidence")
    ap.add_argument("--release-scope", metavar="P0[,P1]", help="priorities in scope at release; overrides system.release_scope; other requirements are reported deferred")
    ap.add_argument("--context", metavar="COMPONENT", help="print the component's spec slice")
    ap.add_argument("--diagram", nargs="?", const="components", choices=DIAGRAMS, help="print a Mermaid diagram (components, runtime: top-to-bottom; hierarchy, risks: left-to-right): " + "; ".join(f"{k}: {v}" for k, v in DIAGRAMS.items()))
    ap.add_argument("--report", choices=["risks", "coverage", "duplicates", "architecture"], help="print Markdown tables: risks, requirement coverage per target, duplicates (glossary terms defined twice, possibly duplicated data models and rules across domains and imported or --ownership-spec specs, terms used outside their domain) or architecture (cross-domain dependencies, unused Domain.uses, layer skips, integration hubs, via edges, lineage channels; with --root, drift counts)")
    ap.add_argument("--ignore-duplicate", metavar="GLOB", action="append", default=[], help="with --report duplicates: model, capability or requirement ID glob ('spec:id' for another spec) to leave out, e.g. a known intentional copy (repeatable)")
    ap.add_argument("--json", action="store_true", help="JSON output")
    ap.add_argument("--check-artifacts", action="store_true", help="check declared source/schema/evidence files and hashes")
    ap.add_argument("--check-ownership", action="store_true", help="with --check-drift: a package (from --deps, or a Cargo.toml [package] / named package.json under --root, not build output or ignored files) owned by no or by several internal components, by source_paths only (test_paths confer no ownership), is an error")
    ap.add_argument("--ownership-spec", metavar="FILE", action="append", default=[], help="with --check-ownership: another spec describing the same repository (repeatable); a package is owned when a component of any given spec owns it, and claimed twice when components of two specs do")
    ap.add_argument("--ownership-ignore", metavar="GLOB", action="append", default=[], help="with --check-ownership: glob on a package's path or name to exempt (repeatable, e.g. 'crates/*-spike')")
    ap.add_argument("--deps", metavar="FILE", type=Path, help="with --check-drift: language-neutral dependency graph (YAML/JSON: packages [{name, path}], edges [{from, to, kind: normal|dev|build}]) checked like source imports")
    ap.add_argument("--render-docs", nargs="+", metavar="FILE", help="regenerate the '<!-- system-spec: KIND -->' blocks in Markdown files from the model (kinds: components, capabilities, contracts, data-models, layers, domains, requirements, evidence, status, risks, evidence-summary, report:risks|coverage|duplicates|architecture, diagram:<kind>)")
    ap.add_argument("--check", action="store_true", help="with --render-docs: write nothing; exit non-zero when a file would change")
    ap.add_argument("--check-test-names", action="store_true", help="with --check-artifacts: a '<file>::<name>' test provenance must name a test found in the file (textual identifier match)")
    ap.add_argument("--check-drift", action="store_true", help="check imports and dependencies (Python, JS/TS, Cargo, --deps) and schema fields (JSON Schema, Modelable .mdl; schema_path#fragment names the type) against the spec")
    ap.add_argument("--forbids-dev", action="store_true", help="with --check-drift: also match layer forbids against dev-dependencies and test files (tests may use what production code may not)")
    ap.add_argument("--check-access", metavar="FILE", type=Path, help="check a resource-access graph (YAML/JSON: access [{component, resource, mode: read|write}], from grants, query logs or access traces): access to a resource owned by another component, or declared by no data model (namespace or storage_role), is an error")
    ap.add_argument("--check-isolation", action="store_true", help="execute opt-in standalone harnesses and shared real/mock capability suites (runs project code)")
    ap.add_argument("--return-schema", action="store_true", help="print JSON Schema for a handoff return (committed as handoff-return.schema.json)")
    ap.add_argument("--check-return", metavar="FILE", help="check an implementer's handoff return (YAML/JSON) against the spec; --allow permits extra changed paths")
    ap.add_argument("--import-path", metavar="ID=FILE", action="append", default=[], help="with --check-imports: use FILE for import ID instead of its 'path' (repeatable; verified by the pin's sha256). Without it a vendored copy 'imports/<id>.yaml' next to the spec is used when 'path' is missing")
    ap.add_argument("--check-imports", action="store_true", help="verify pinned imports against the imported specs (paths resolve from this spec's directory, inside --root)")
    ap.add_argument("--workspace", action="store_true", help="treat the positional argument as a workspace manifest: validate every member at --stage (default release) and check imports, links and cycles across members (offline)")
    ap.add_argument("--check-report", metavar="JUNIT", action="append", default=[], help="check JUnit run reports (repeatable): every test binds one requirement version via a 'verifies' property; test evidence agrees with the reports")
    ap.add_argument("--test-pattern", metavar="REGEX", action="append", default=[], help="with --check-report and --root: regex matched per line against file content (repeatable, e.g. '^\\s*#\\[(?:\\w+::)*test\\b' for Rust, '^func Test' for Go); every matching file under a component's test_paths shall have a reported test")
    ap.add_argument("--max-unbound", metavar="N", type=int, help="with --check-report --report-scope evidence: fail when more than N reported tests owned by internal components are named by no evidence (a ratchet for brownfield adoption; unowned and external-component tests are listed but not counted, so specs sharing one report each hold their own count)")
    ap.add_argument("--verbose", action="store_true", help="with --check-report --report-scope evidence: list the unbound tests per file too")
    ap.add_argument("--test-glob", metavar="PATTERN", action="append", default=[], help="with --check-report and --root: file-name pattern of test files (repeatable, e.g. 'test_*.py' '*.test.ts'); every matching file under a component's test_paths shall have a reported test")
    ap.add_argument("--report-scope", choices=["all", "evidence"], default="all", help="with --check-report: 'all' (default) binds every reported test; 'evidence' checks only tests named by test evidence and counts the rest (brownfield adoption)")
    ap.add_argument("--selector-prefix", metavar="SELECTOR=PREFIX", action="append", default=[], help="with --check-report: test-ID prefix of the reported tests a runner selector in test_paths stands for (e.g. 'tool::-p core=core::'); nextest '-p NAME' is built in")
    ap.add_argument("--test-map", metavar="FILE", type=Path, help="with --check-report or --emit-evidence: YAML/JSON map of test ID -> 'requirement@version', applied as if each test carried that 'verifies' property")
    ap.add_argument("--bind", nargs="*", metavar="SUBJECT", help="print subject_bindings (paste into the spec; refreshed evidence and run artifact digests follow as comments, to apply by hand) for SUBJECTs, default every bound subject: hashes of the provider's tracked source_paths files; requires --revision and --root, refuses when the files differ from the revision")
    ap.add_argument("--revision", metavar="REV", help="with --bind: git revision the binding describes")
    ap.add_argument("--include", metavar="GLOB", action="append", default=[], help="with --bind: only files matching GLOB (path or file name; repeatable)")
    ap.add_argument("--emit-test-map", metavar="JUNIT", action="append", default=[], help="print a --test-map (report ID -> file::name provenance, plus the requirements of evidence citing the file) for cargo-nextest JUnit reports; needs --cargo-metadata (repeatable)")
    ap.add_argument("--cargo-metadata", metavar="FILE", type=Path, action="append", default=[], help="with --emit-test-map: output of `cargo metadata --format-version 1 --no-deps` for the workspace (or crate) the tests ran in; one per --emit-test-map, in order (a single one serves all); paths are relative to --root (default: the current directory)")
    ap.add_argument("--emit-evidence", metavar="JUNIT", action="append", default=[], help="print test Evidence records derived from JUnit run reports (repeatable)")
    ap.add_argument("--export", choices=["backstage", "structurizr"], help="print a Backstage catalog (YAML) or Structurizr DSL workspace for the spec")
    ap.add_argument("--owner", default="unknown", help="owner for --export backstage (Backstage requires one; not modeled)")
    ap.add_argument("--plan", metavar="ID", help="delivery plan for a change to ID: provider-first component waves, slices, evidence to revisit")
    ap.add_argument("--check-scope", metavar="COMPONENT", help="check --changed files stay inside COMPONENT's paths (handoff scope)")
    ap.add_argument("--changed", metavar="FILE", help="file listing changed paths, one per line ('-' for stdin), e.g. from git diff --name-only")
    ap.add_argument("--allow", metavar="PATH", action="append", default=[], help="extra path allowed by --check-scope (repeatable)")
    ap.add_argument("--root", type=Path, help="explicit repository root for --check-artifacts / --check-drift, schema keys in --report duplicates (default: the spec's directory), drift counts in --report architecture, the git check of the acceptance report and the status block of --render-docs")
    ap.add_argument("--version", action="store_true", help="print installed version and exit")
    a = ap.parse_args(argv)
    if a.version:
        print(version or package_version()); return 0
    if a.report_scope != "all" and not a.check_report: ap.error("--report-scope requires --check-report")
    if a.test_map and not (a.check_report or a.emit_evidence): ap.error("--test-map requires --check-report or --emit-evidence")
    if a.compat_architecture != "notes" and not a.compat: ap.error("--compat-architecture requires --compat")
    if a.max_cross_domain is not None and a.max_cross_domain < 0: ap.error("--max-cross-domain N requires N >= 0")
    if a.max_unbound is not None and (not a.check_report or a.report_scope != "evidence" or a.max_unbound < 0): ap.error("--max-unbound N (N >= 0) requires --check-report and --report-scope evidence")
    if a.emit_test_map and len(a.cargo_metadata) not in (1, len(a.emit_test_map)): ap.error("--emit-test-map requires one --cargo-metadata per report, in order (or a single one for all)")
    if a.cargo_metadata and not a.emit_test_map: ap.error("--cargo-metadata requires --emit-test-map")
    if a.verbose and not a.check_report: ap.error("--verbose requires --check-report")
    if (a.test_glob or a.test_pattern) and (a.root is None or not a.check_report): ap.error("--test-glob and --test-pattern require --check-report and --root")
    for p in a.test_pattern:
        try: re.compile(p)
        except re.error as x: ap.error(f"--test-pattern {p!r}: {x}")
    if a.check_scope and a.changed is None: ap.error("--check-scope requires --changed")
    if a.selector_prefix and not a.check_report: ap.error("--selector-prefix requires --check-report")
    if any("=" not in x for x in a.selector_prefix): ap.error("--selector-prefix takes SELECTOR=PREFIX")
    if a.import_path and not a.check_imports: ap.error("--import-path requires --check-imports")
    if any("=" not in x for x in a.import_path): ap.error("--import-path takes ID=FILE")
    if a.check_test_names and not a.check_artifacts: ap.error("--check-test-names requires --check-artifacts")
    if a.bind is not None and not (a.revision and a.root): ap.error("--bind requires --revision and --root")
    if (a.revision or a.include) and a.bind is None: ap.error("--revision and --include require --bind")
    if a.check and not a.render_docs: ap.error("--check requires --render-docs")
    if a.deps and not a.check_drift: ap.error("--deps requires --check-drift")
    if a.forbids_dev and not a.check_drift: ap.error("--forbids-dev requires --check-drift")
    dup = a.report == "duplicates"
    if a.ignore_duplicate and not dup: ap.error("--ignore-duplicate requires --report duplicates")
    if (a.check_ownership or a.ownership_ignore or (a.ownership_spec and not dup)) and not a.check_drift: ap.error("--check-ownership, --ownership-spec and --ownership-ignore require --check-drift (--ownership-spec also works with --report duplicates)")
    if (a.ownership_ignore or (a.ownership_spec and not dup)) and not a.check_ownership: ap.error("--ownership-ignore and --ownership-spec require --check-ownership")
    if (a.check_artifacts or a.check_drift or a.check_imports or a.check_isolation) and a.root is None: ap.error("--check-artifacts, --check-drift, --check-imports and --check-isolation require --root")
    if a.workspace:
        errs = check_workspace(a.spec, a.stage or "release")
        out = {"valid": not errs, "errors": errs}
        print(json.dumps(out, indent=2) if a.json else "VALID" if not errs else "\n".join(errs)); return 0 if not errs else 1
    if a.schema:
        print(json.dumps(json_schema(), indent=2)); return 0
    if a.return_schema:
        print(json.dumps(return_json_schema(), indent=2)); return 0
    if a.fragment_schema:
        print(json.dumps(fragment_json_schema(), indent=2)); return 0
    try:
        spec = load_spec(a.spec)
        old = (load_revision(a.spec, a.compat[4:]) if a.compat.startswith("git:") else load_spec(a.compat)) if a.compat else None
    except (OSError, yaml.YAMLError, ValidationError, IncludeError, subprocess.SubprocessError, tarfile.TarError) as e:
        out = {"valid": False, "schema_errors": [str(e)]}
    else:
        known = {spec.system.id, *(x.id for x in spec.capabilities + spec.components + spec.data_models + spec.requirements), *(f"{i.id}:{k}" for i in spec.system.imports for k in i.capabilities)}
        scope = [s.strip() for s in a.release_scope.split(",") if s.strip()] if a.release_scope else None
        stale = []
        arch = architecture_changes(old, spec) if old else []
        compat = lambda: (compare_specs(old, spec) + (arch if a.compat_architecture == "strict" else []) if old else []) + (
            [f"[ratchet] {n} cross-domain dependencies exceed --max-cross-domain {a.max_cross_domain}"] if a.max_cross_domain is not None and (n := len(cross_domain_dependencies(spec))) > a.max_cross_domain else [])
        notes = {"architecture_changes": arch} if old else {}
        checks = a.check_artifacts or a.check_isolation or a.check_drift or a.check_imports or a.check_access
        if checks:
            staged = bool(a.stage or old or a.max_cross_domain is not None)
            errs = validate_spec(spec, a.stage or "release", release_scope=scope) + compat() if staged else []
            extra = {}
            if a.check_artifacts: errs += check_artifacts(spec, a.root, stale, a.check_test_names)
            if a.check_isolation: errs += check_isolation(spec, a.root)
            if a.check_access: errs += check_access(spec, a.check_access)
            if a.check_drift:
                others = {}
                for f in a.ownership_spec:
                    try: others[Path(f).stem if Path(f).stem not in (*others, Path(a.spec).stem) else f] = load_spec(f)
                    except (OSError, yaml.YAMLError, ValidationError, IncludeError) as e: errs.append(f"drift: cannot load ownership spec '{f}': {e}")
                drift = check_drift(spec, a.root, a.deps, a.check_ownership, a.ownership_ignore, others, Path(a.spec).stem, a.forbids_dev); errs += drift["errors"]; extra = {k: v for k, v in drift.items() if k != "errors"}
            if a.check_imports: errs += check_imports(spec, a.root, Path(a.spec).parent, dict(x.split("=", 1) for x in a.import_path))
            out = {"valid": not errs, **({"stage": a.stage or "release", **stage_reports(spec, a.stage or "release", scope, a.root, a.spec), **notes} if staged else {}), "errors": errs, **extra, **({"stale": stale} if stale else {})}
        elif a.context:
            if a.context not in {c.id for c in spec.components}: out = {"valid": False, "errors": [f"Unknown --context component '{a.context}'"]}
            else:
                sl = context_slice(spec, a.context)
                print(json.dumps(sl, indent=2) if a.json else yaml.safe_dump(sl, sort_keys=False, default_flow_style=None), end=""); return 0
        elif a.export:
            print(yaml.safe_dump_all(export_backstage(spec, a.owner), sort_keys=False) if a.export == "backstage" else export_structurizr(spec), end=""); return 0
        elif a.emit_test_map:
            try: tm, bad = nextest_test_map(spec, [([j], json.loads(a.cargo_metadata[min(i, len(a.cargo_metadata) - 1)].read_text(encoding="utf-8"))) for i, j in enumerate(a.emit_test_map)], a.root or ".")
            except (OSError, ET.ParseError, ValueError, KeyError, TypeError) as e: print(f"error: --emit-test-map: {e}", file=sys.stderr); return 1
            print(json.dumps(tm, indent=2) if a.json else yaml.safe_dump(tm, sort_keys=False, default_flow_style=None), end="")
            if bad: print(f"note: {len(bad)} reported tests not resolved to a source file (macro-generated, cfg-gated or `#[path]`-less modules): {', '.join(bad[:5])}{' ...' if len(bad) > 5 else ''}", file=sys.stderr)
            return 0
        elif a.check_report or a.emit_evidence:
            notes = {}
            try:
                tmap = load_test_map(a.test_map) if a.test_map else None
                if a.emit_evidence:
                    ev = evidence_from_report(spec, a.emit_evidence, tmap)
                    print(json.dumps(ev, indent=2) if a.json else yaml.safe_dump(ev, sort_keys=False, default_flow_style=None), end=""); return 0
                errs = check_report(spec, a.check_report, a.root, a.test_glob, a.report_scope, tmap, notes, dict(x.split("=", 1) for x in a.selector_prefix), a.test_pattern, a.max_unbound)
            except (OSError, ET.ParseError, ValueError, yaml.YAMLError) as e: errs = [f"report: {e}"]
            out = {"valid": not errs, "errors": errs, **({"unbound_tests": notes["unbound"], "unbound_owned_tests": notes["unbound_owned"], "unbound_not_counted": notes["unbound_foreign"], "unbound_by_component": {c: sum(f.values()) for c, f in notes["unbound_by"].items()}, **({"unbound_files": notes["unbound_by"]} if a.verbose else {})} if a.report_scope == "evidence" and "unbound" in notes else {})}
        elif a.check_return:
            try: ret = HandoffReturn.model_validate(yaml.safe_load(Path(a.check_return).read_text(encoding="utf-8")))
            except (OSError, yaml.YAMLError, ValidationError) as e: out = {"valid": False, "errors": [f"return: {e}"]}
            else:
                errs = check_return(spec, ret, a.allow)
                out = {"valid": not errs, "errors": errs, "findings": [f.model_dump() for f in ret.findings]}
        elif a.plan:
            if a.plan not in known: out = {"valid": False, "errors": [f"Unknown --plan ID '{a.plan}'"]}
            else:
                plan = change_plan(spec, a.plan)
                print(json.dumps(plan, indent=2) if a.json else yaml.safe_dump(plan, sort_keys=False, default_flow_style=None), end=""); return 0
        elif a.check_scope:
            if a.check_scope not in {c.id for c in spec.components}: out = {"valid": False, "errors": [f"Unknown --check-scope component '{a.check_scope}'"]}
            else:
                try: lines = (sys.stdin.read() if a.changed == "-" else Path(a.changed).read_text(encoding="utf-8")).splitlines()
                except OSError as e: lines, out = None, {"valid": False, "errors": [f"cannot read --changed: {e}"]}
                if lines is not None:
                    errs = check_scope(spec, a.check_scope, [l for l in lines if l.strip()], a.allow)
                    out = {"valid": not errs, "errors": errs}
        elif a.evidence_report:
            rep = evidence_report(spec)
            print(json.dumps(rep, indent=2) if a.json else yaml.safe_dump(rep, sort_keys=False, default_flow_style=None), end=""); return 0
        elif a.bind is not None:
            try: res = bind_subjects(spec, a.root, a.revision, a.bind, a.include)
            except (OSError, ValueError, subprocess.SubprocessError) as e: out = {"valid": False, "errors": [f"bind: {e}"]}
            else:
                if a.json: print(json.dumps(res, indent=2), end="")
                else:  # only subject_bindings is spec content; the refreshed digests are comments, so the output can be pasted whole
                    print(yaml.safe_dump({"subject_bindings": res["subject_bindings"]}, sort_keys=False, default_flow_style=None), end="")
                    for k, what in (("evidence_artifacts", "evidence record"), ("run_artifacts", "run")):
                        if res.get(k): print(f"# refreshed digests, update each {what}'s `artifacts` by hand:\n" + "".join(f"#   {x}: {json.dumps(d)}\n" for x, d in res[k].items()), end="")
                return 0
        elif a.render_docs:
            errs = render_docs(spec, a.render_docs, a.check, a.root, a.spec)
            out = {"valid": not errs, "errors": errs}
        elif a.diagram: print(diagram(spec, a.diagram)); return 0
        elif a.report:
            others = import_specs(spec, a.spec) if a.report == "duplicates" else None
            for f in a.ownership_spec if others is not None else ():
                try: others[Path(f).stem] = load_spec(f)
                except (OSError, yaml.YAMLError, ValidationError, IncludeError) as e: print(f"error: cannot load --ownership-spec '{f}': {e}", file=sys.stderr); return 1
            root = a.root or (Path(a.spec).parent if a.report == "duplicates" else None)  # schema keys: --root, else the spec's directory
            print(json.dumps(report_data(spec, a.report, others, a.ignore_duplicate, root), indent=2) if a.json else report(spec, a.report, others, a.ignore_duplicate, root)); return 0
        elif a.impact_paths: out = impact_paths(spec, [q for p in a.impact_paths for q in (sys.stdin.read().split("\n") if p == "-" else [p]) if q.strip()])
        elif a.impact: out = impact_analysis(spec, a.impact) if a.impact in known else {"valid": False, "errors": [f"Unknown --impact ID '{a.impact}'"]}
        else:
            stage = a.stage or "release"
            errs = validate_spec(spec, stage, release_scope=scope) + compat()
            out = {"valid": not errs, "stage": stage, "errors": errs, **stage_reports(spec, stage, scope, a.root, a.spec), **notes}
    if a.json: print(json.dumps(out, indent=2))
    elif "valid" not in out: print("\n".join(f"{k}: {', '.join(v)}" for k, v in out.items()))
    else:
        print("VALID" if out["valid"] else "\n".join(out.get("errors") or out["schema_errors"]))
        if out.get("architecture_changes") and a.compat_architecture == "notes": print("\n".join(f"note: {x}" for x in out["architecture_changes"]))
        if out.get("omitted_categories"): print(f"note: verification categories not required by this project: {', '.join(out['omitted_categories'])}")
        if acc := out.get("acceptance"):
            print(f"note: accepted for {acc['stage']} by {acc['accepted_by']} on {acc['accepted_on']} at {acc['revision']}; --stage {acc['stage']} {'passes' if acc['passes'] else 'does not pass'} now")
            if acc["stale"]: print(f"note: acceptance may be stale: {'; '.join(acc['stale'])}")
            if not acc["code_checked"]: print("note: code changes since the accepted revision were not checked (pass --root in a git checkout)")
        if out.get("stage") in ("verification", "release"):
            for k, what in (("formal_unassessed", "have no formal verification assessment (formal_assessment)"), ("formal_no_evidence", "are assessed as needing formal verification but have no passing model-check or proof evidence")):
                if out.get(k): print(f"note: components that {what}: {', '.join(out[k])}")
            if out.get("formal_accepted_gaps"): print(f"note: formal verification gaps accepted by a risk (formal_assessment.risk): {', '.join(f'{c} ({r})' for c, r in out['formal_accepted_gaps'].items())}")
        if out.get("unbound_tests"):
            print(f"note: {out['unbound_tests']} reported tests not named by evidence were not checked (--report-scope evidence)")
            for c, n in sorted(out["unbound_by_component"].items(), key=lambda kv: (-kv[1], kv[0])):
                print(f"  {c}: {n}" + (" (not owned by an internal component; not counted by --max-unbound)" if c in out["unbound_not_counted"] else ""))
                for f, k in sorted(out.get("unbound_files", {}).get(c, {}).items(), key=lambda kv: (-kv[1], kv[0])): print(f"    {f}: {k}")
        if out.get("unchecked"): print(f'note: {len(out["unchecked"])} items not checked (see --json "unchecked")')
        if out.get("proposed"): print(f"note: proposed, not yet agreed: {len(out['proposed'])} requirements ({', '.join(out['proposed'])}); deferred at release")
        if out.get("deferred"): print(f"note: deferred by release scope (not passed): {len(out['deferred']['requirements'])} requirements, {len(out['deferred']['risks'])} risks, entities {', '.join(out['deferred']['entities'])}")
        if out["valid"] and (waiver_ids := set(out.get("waivers", []))):
            for waiver in spec.risks:
                if waiver.id in waiver_ids:
                    print(f"note: active waiver '{waiver.id}' ({waiver.waives}) on '{waiver.target}' with expiry {waiver.expires}")
    return 0 if out.get("valid", True) else 1

if __name__ == "__main__":
    sys.exit(main())
