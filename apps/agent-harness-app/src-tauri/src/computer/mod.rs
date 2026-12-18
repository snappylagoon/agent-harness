//! Computer use, native side. This step holds the engine seam only: the trait, the pure decisions and a scripted fake.
//! The real Windows UI Automation engine comes in slice c3. No OS call lives here.
pub(crate) mod engine;
#[cfg(test)]
pub(crate) mod fake;
