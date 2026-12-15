//! Native consumer of protocol/BrowserAutomation. Inputs arrive only from the
//! future private retained-controller claim; parsing never issues authority.
use serde::{Deserialize, Serialize};
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Reference {
    pub controller_instance_id: String,
    pub controller_epoch: u64,
}
impl Reference {
    pub(crate) fn valid(&self) -> bool {
        id(&self.controller_instance_id) && epoch(self.controller_epoch)
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Identity {
    pub tenant: String,
    pub session_id: String,
    pub pane_id: String,
    pub instance_id: String,
    pub controller_instance_id: String,
    pub controller_epoch: u64,
    pub lease_epoch: u64,
    pub grant_id: String,
    pub expires_at: u64,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Navigation {
    ApprovedOrigins {
        origins: Vec<String>,
    },
    /// Any public http(s) origin (the authority of an approved or bypassed tool call); loopback, private, IP and other schemes stay refused.
    AnyPublic,
    OwnedLocalFixture {
        fixture_grant_id: String,
        listener_identity: String,
        listener_generation: u64,
        origin: String,
        expires_at: u64,
    },
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Authority {
    pub navigation: Navigation,
    pub screenshots: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Action {
    Open {
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        engine: Option<super::driver::EngineKind>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        profile: Option<super::driver::profile::ProfileMode>,
    },
    Navigate {
        expected_page_epoch: u64,
        url: String,
    },
    Snapshot {
        expected_page_epoch: u64,
        max_nodes: u32,
        max_text_chars: u32,
    },
    Click {
        expected_page_epoch: u64,
        document_id: String,
        snapshot_id: String,
        element_ref: String,
    },
    Type {
        expected_page_epoch: u64,
        document_id: String,
        snapshot_id: String,
        element_ref: String,
        text: String,
    },
    Screenshot {
        expected_page_epoch: u64,
        document_id: String,
    },
    Close {
        expected_page_epoch: u64,
    },
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub identity: Identity,
    pub action_id: String,
    pub cleanup_operation_id: String,
    pub deadline_at: u64,
    pub authority: Authority,
    pub action: Action,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Refusal {
    InvalidRequest,
    Expired,
    UnsupportedTarget,
}
fn id(value: &str) -> bool {
    !value.is_empty()
        && value.encode_utf16().count() <= 256
        && !value.chars().any(|c| c <= ' ' || c == '\u{7f}')
}
fn epoch(value: u64) -> bool {
    (1..=MAX_SAFE_INTEGER).contains(&value)
}
fn canonical_url(value: &str) -> Option<tauri::Url> {
    let url = tauri::Url::parse(value).ok()?;
    (value.chars().count() <= 4096
        && matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str() == value)
        .then_some(url)
}
fn public_origin(value: &str) -> bool {
    let Ok(url) = tauri::Url::parse(value) else {
        return false;
    };
    let host = url.host_str().unwrap_or("");
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.origin().ascii_serialization() == value
        && value.len() <= 2048
        && host.contains('.')
        && !host.ends_with('.')
        && host.parse::<std::net::IpAddr>().is_err()
        && !host.starts_with('[')
        && !["localhost", "local", "internal"]
            .iter()
            .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")))
}
impl Navigation {
    pub(crate) fn allows(&self, value: &str, now_ms: u64) -> bool {
        let Some(url) = canonical_url(value) else {
            return false;
        };
        let origin = url.origin().ascii_serialization();
        match self {
            Self::ApprovedOrigins { origins } => origins.contains(&origin),
            Self::AnyPublic => public_origin(&origin),
            Self::OwnedLocalFixture {
                origin: allowed,
                expires_at,
                ..
            } => now_ms < *expires_at && allowed == &origin,
        }
    }
    fn valid(&self, deadline: u64) -> bool {
        match self {
            Self::AnyPublic => true,
            Self::ApprovedOrigins { origins } => {
                !origins.is_empty()
                    && origins.len() <= 16
                    && origins.iter().all(|origin| public_origin(origin))
                    && origins
                        .iter()
                        .collect::<std::collections::BTreeSet<_>>()
                        .len()
                        == origins.len()
            }
            Self::OwnedLocalFixture {
                fixture_grant_id,
                listener_identity,
                listener_generation,
                origin,
                expires_at,
            } => {
                let Ok(url) = tauri::Url::parse(origin) else {
                    return false;
                };
                id(fixture_grant_id)
                    && id(listener_identity)
                    && epoch(*listener_generation)
                    && epoch(*expires_at)
                    && deadline <= *expires_at
                    && url.scheme() == "http"
                    && url.host_str() == Some("127.0.0.1")
                    && url.origin().ascii_serialization() == *origin
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.port().is_some_and(|port| port >= 1024)
            }
        }
    }
}
impl Request {
    pub(crate) fn reference(&self) -> Reference {
        Reference {
            controller_instance_id: self.identity.controller_instance_id.clone(),
            controller_epoch: self.identity.controller_epoch,
        }
    }
    pub(crate) fn parse(value: serde_json::Value, now_ms: u64) -> Result<Self, Refusal> {
        if serde_json::to_vec(&value)
            .map_err(|_| Refusal::InvalidRequest)?
            .len()
            > 128 * 1024
        {
            return Err(Refusal::InvalidRequest);
        }
        let request: Self = serde_json::from_value(value).map_err(|_| Refusal::InvalidRequest)?;
        request.validate(now_ms)?;
        Ok(request)
    }
    pub(crate) fn validate(&self, now_ms: u64) -> Result<(), Refusal> {
        let identity = &self.identity;
        if ![
            &identity.tenant,
            &identity.session_id,
            &identity.pane_id,
            &identity.instance_id,
            &identity.controller_instance_id,
            &identity.grant_id,
            &self.action_id,
            &self.cleanup_operation_id,
        ]
        .iter()
        .all(|value| id(value))
            || ![
                identity.controller_epoch,
                identity.lease_epoch,
                identity.expires_at,
                self.deadline_at,
            ]
            .into_iter()
            .all(epoch)
            || self.deadline_at > identity.expires_at
            || !self.authority.navigation.valid(self.deadline_at)
        {
            return Err(Refusal::InvalidRequest);
        }
        if now_ms >= self.deadline_at || now_ms >= identity.expires_at {
            return Err(Refusal::Expired);
        }
        if self.deadline_at - now_ms > 30_000 || identity.expires_at - now_ms > 600_000 {
            return Err(Refusal::InvalidRequest);
        }
        match &self.action {
            Action::Open { url, .. } | Action::Navigate { url, .. } => {
                if !self.authority.navigation.allows(url, now_ms) {
                    return Err(Refusal::UnsupportedTarget);
                }
            }
            Action::Snapshot {
                max_nodes,
                max_text_chars,
                ..
            } => {
                if !(1..=500).contains(max_nodes) || !(1..=20_000).contains(max_text_chars) {
                    return Err(Refusal::InvalidRequest);
                }
            }
            Action::Click {
                document_id,
                snapshot_id,
                element_ref,
                ..
            }
            | Action::Type {
                document_id,
                snapshot_id,
                element_ref,
                ..
            } => {
                if ![document_id, snapshot_id, element_ref]
                    .into_iter()
                    .all(|value| id(value))
                {
                    return Err(Refusal::InvalidRequest);
                }
            }
            Action::Screenshot { document_id, .. } => {
                if !id(document_id) || !self.authority.screenshots {
                    return Err(Refusal::InvalidRequest);
                }
            }
            Action::Close { .. } => {}
        }
        if let Action::Type { text, .. } = &self.action {
            if text.encode_utf16().count() > 4096 {
                return Err(Refusal::InvalidRequest);
            }
        }
        let page = match &self.action {
            Action::Open { .. } => None,
            Action::Navigate {
                expected_page_epoch,
                ..
            }
            | Action::Snapshot {
                expected_page_epoch,
                ..
            }
            | Action::Click {
                expected_page_epoch,
                ..
            }
            | Action::Type {
                expected_page_epoch,
                ..
            }
            | Action::Screenshot {
                expected_page_epoch,
                ..
            }
            | Action::Close {
                expected_page_epoch,
            } => Some(*expected_page_epoch),
        };
        if page.is_some_and(|value| !epoch(value)) {
            return Err(Refusal::InvalidRequest);
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn packet() -> serde_json::Value {
        serde_json::from_str(include_str!("automation-request.fixture.json")).unwrap()
    }
    #[test]
    fn exact_canonical_wire_request_roundtrips_without_new_authority() {
        let value = packet();
        let request = Request::parse(value.clone(), 1000).unwrap();
        assert_eq!(serde_json::to_value(request).unwrap(), value);
    }
    #[test]
    fn evaluator_selector_endpoint_path_and_profile_cannot_expand_native_action() {
        for key in [
            "script",
            "selector",
            "endpoint",
            "path",
            "profile",
            "coordinates",
        ] {
            let mut value = packet();
            value["action"][key] = "untrusted".into();
            assert_eq!(Request::parse(value, 1000), Err(Refusal::InvalidRequest));
        }
    }
    #[test]
    fn native_expiry_and_action_deadline_refuse_before_io() {
        for (now, expires, deadline, error) in [
            (5000, 10000, 5000, Refusal::Expired),
            (1000, 10000, 12000, Refusal::InvalidRequest),
            (1000, 10000, 40000, Refusal::InvalidRequest),
        ] {
            let mut value = packet();
            value["identity"]["expires_at"] = expires.into();
            value["deadline_at"] = deadline.into();
            assert_eq!(Request::parse(value, now), Err(error));
        }
    }
    #[test]
    fn native_origin_validation_refuses_file_credentials_and_local_aliases() {
        for url in [
            "file:///synthetic",
            "javascript:alert(1)",
            "https://user:pass@example.com/",
            "http://localhost:49321/",
            "http://127.0.0.1:49322/",
        ] {
            let mut value = packet();
            value["action"]["url"] = url.into();
            assert_eq!(Request::parse(value, 1000), Err(Refusal::UnsupportedTarget));
        }
    }
    #[test]
    fn native_identity_and_epoch_ceiling_are_not_lossy_numbers() {
        for epoch in [0, MAX_SAFE_INTEGER + 1] {
            let mut value = packet();
            value["identity"]["controller_epoch"] = epoch.into();
            assert_eq!(Request::parse(value, 1000), Err(Refusal::InvalidRequest));
        }
    }
}
#[cfg(test)]
mod engine_flag_tests {
    use super::*;
    use crate::browser::driver::{profile::ProfileMode, EngineKind};
    fn open(engine: Option<&str>, profile: Option<&str>) -> serde_json::Value {
        let mut value: serde_json::Value = serde_json::from_str(include_str!("automation-request.fixture.json")).unwrap();
        if let Some(e) = engine {
            value["action"]["engine"] = e.into();
        }
        if let Some(p) = profile {
            value["action"]["profile"] = p.into();
        }
        value
    }
    #[test]
    fn open_parses_with_and_without_engine_and_profile() {
        let cases = [
            (None, None, None, None),
            (Some("cdp"), None, Some(EngineKind::Cdp), None),
            (Some("in_page"), Some("site"), Some(EngineKind::InPage), Some(ProfileMode::Site)),
            (None, Some("fresh"), None, Some(ProfileMode::Fresh)),
        ];
        for (engine, profile, want_engine, want_profile) in cases {
            let value = open(engine, profile);
            let request = Request::parse(value.clone(), 1000).unwrap();
            match &request.action {
                Action::Open { engine, profile, .. } => assert_eq!((*engine, *profile), (want_engine, want_profile)),
                other => panic!("{other:?}"),
            }
            assert_eq!(serde_json::to_value(request).unwrap(), value, "round trip keeps absent fields absent");
        }
    }
    #[test]
    fn unknown_engine_or_profile_value_is_invalid() {
        for (engine, profile) in [(Some("webkit"), None), (None, Some("forever")), (Some("CDP"), None)] {
            assert_eq!(Request::parse(open(engine, profile), 1000), Err(Refusal::InvalidRequest));
        }
    }
}
