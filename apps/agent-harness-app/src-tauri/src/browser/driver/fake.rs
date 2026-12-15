//! Scripted engine for tests: outcome queue, call log, fault injection.
use super::engine::*;
use std::collections::VecDeque;

#[derive(Default)]
pub(crate) struct FakeEngine {
    pub caps: EngineCapabilities,
    pub document: Option<DocumentFact>,
    outcomes: VecDeque<Result<ScriptOutcome, EngineFault>>,
    log: Vec<String>,
    interrupted: bool,
    closed: bool,
}
impl FakeEngine {
    pub fn push(&mut self, outcome: ScriptOutcome) {
        self.outcomes.push_back(Ok(outcome));
    }
    /// Queue an `Ok` outcome carrying an observation.
    pub fn push_observed(&mut self, mut outcome: ScriptOutcome, observation: Observation) {
        outcome.observation = Some(observation);
        self.outcomes.push_back(Ok(outcome));
    }
    pub fn fail_next(&mut self, fault: EngineFault) {
        self.outcomes.push_back(Err(fault));
    }
    pub fn calls(&self) -> &[String] {
        &self.log
    }
    pub fn was_interrupted(&self) -> bool {
        self.interrupted
    }
}
impl BrowserEngine for FakeEngine {
    fn capabilities(&self) -> EngineCapabilities {
        self.caps
    }
    fn evaluate_script(&mut self, call: ScriptCall) -> Result<ScriptOutcome, EngineFault> {
        self.log.push(call.command);
        self.outcomes.pop_front().unwrap_or(Err(EngineFault::Unavailable))
    }
    fn capture_viewport(&mut self, _limits: CaptureLimits) -> Result<CapturedPng, EngineFault> {
        self.log.push("capture_viewport".into());
        Err(EngineFault::Unavailable)
    }
    fn current_document(&self) -> DocumentFact {
        self.document.clone().unwrap_or(DocumentFact { epoch: 0, url: String::new() })
    }
    fn interrupt(&mut self) {
        self.interrupted = true;
    }
    fn close(&mut self) -> CleanupFact {
        self.closed = true;
        CleanupFact { native_closed: true, profile_released: true }
    }
}
impl BrowserEngineFactory for FakeEngine {
    fn open_page(&mut self, _spec: PageSpec) -> Result<Box<dyn BrowserEngine>, EngineFault> {
        match self.outcomes.pop_front() {
            Some(Err(f)) => Err(f),
            _ => Ok(Box::new(FakeEngine { caps: self.caps, ..Default::default() })),
        }
    }
}
