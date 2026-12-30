// Narrow public binding composition values for host composition. Concrete
// provider factories and protocol tables stay out of the SDK Authoring entry.
export { bindingFor, defaultProviders, DESCRIBERS } from "./bindings/index";
export { SharedAiBinding, createSharedOpenAiBinding } from "./bindings/shared-ai/Binding";
export type { SharedAiBindingOptions } from "./bindings/shared-ai/Binding";
