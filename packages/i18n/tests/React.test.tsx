import { GlobalRegistrator } from "@happy-dom/global-registrator";
GlobalRegistrator.register();
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { createLocalization } from "../src";
import { LocalizationProvider, useLocalization } from "../src/react";
afterEach(cleanup);

test.each(["initialize", "deferred initialize", "activate"])("settled %s snapshot cannot overwrite a newer loading request", async (source) => {
  const resolve: Array<(value: {}) => void> = [];
  const engine = createLocalization({
    development: true,
    ports: { readPreference: () => source === "deferred initialize" ? "en-XA" : undefined },
    loadCatalog: () => new Promise((done) => { resolve.push(done); }),
  });
  let activate!: ReturnType<typeof useLocalization>["activate"];
  function Probe() {
    const context = useLocalization();
    activate = context.activate;
    return <span data-testid="status">{context.state.status}:{context.state.requestId}</span>;
  }
  const view = render(<LocalizationProvider engine={engine}><Probe /></LocalizationProvider>);
  if (source === "activate") await act(async () => {});
  let pending!: ReturnType<typeof activate>;
  await act(async () => {
    if (source === "activate") void activate("en");
    pending = activate("en-XA");
    if (source === "deferred initialize") resolve[0]!({});
  });
  expect(view.getByTestId("status").textContent).toBe(`loading:${engine.getState().requestId}`);
  await act(async () => { resolve.at(-1)!({}); await pending; });
  expect(view.getByTestId("status").textContent).toBe(`ready:${engine.getState().requestId}`);
});

test.each(["ready", "failed", "cancelled"])("superseded activation settlement preserves current %s status", async (outcome) => {
  const deferred: Array<{ resolve: (value: {}) => void; reject: (error: Error) => void }> = [];
  const engine = createLocalization({ development: true, loadCatalog: () => new Promise((resolve, reject) => { deferred.push({ resolve, reject }); }) });
  let activate!: ReturnType<typeof useLocalization>["activate"];
  function Probe() {
    const context = useLocalization();
    activate = context.activate;
    return <span data-testid="status">{context.state.status}:{context.state.requestId}</span>;
  }
  const view = render(<LocalizationProvider engine={engine}><Probe /></LocalizationProvider>);
  await act(async () => {});
  let first!: ReturnType<typeof activate>;
  let current!: ReturnType<typeof activate>;
  act(() => { first = activate("en-XA"); current = activate("en-XA"); });
  await act(async () => {
    if (outcome === "cancelled") engine.cancel();
    if (outcome === "failed") deferred[1]!.reject(new Error("unavailable"));
    else deferred[1]!.resolve({});
    await current;
  });
  const expected = `${outcome === "failed" ? "failed" : "ready"}:${engine.getState().requestId}`;
  expect(view.getByTestId("status").textContent).toBe(expected);
  await act(async () => { deferred[0]!.resolve({}); await first; });
  expect(view.getByTestId("status").textContent).toBe(expected);
});

test("provider exposes loading and ready and cancels pending activation on unmount", async () => {
  let resolve!: (value: {}) => void;
  const engine = createLocalization({ development: true, loadCatalog: () => new Promise((done) => { resolve = done; }) });
  let activate!: ReturnType<typeof useLocalization>["activate"];
  function Probe() {
    const locale = useLocalization();
    activate = locale.activate;
    return <span data-testid="status">{locale.state.status}:{locale.engine.t("common.actions.cancel")}</span>;
  }
  const view = render(<LocalizationProvider engine={engine}><Probe /></LocalizationProvider>);
  await act(async () => {});
  let pending!: ReturnType<typeof activate>;
  act(() => { pending = activate("en-XA"); });
  expect(view.getByTestId("status").textContent).toBe("loading:Cancel");
  view.unmount();
  await act(async () => { resolve({}); await pending; });
  expect(engine.getState()).toMatchObject({ status: "ready", locale: "en" });
});

test("provider instances isolate user locales", async () => {
  const first = createLocalization({ development: true, ports: { readPreference: () => "en-XA" } });
  const second = createLocalization();
  function Probe() { const { engine } = useLocalization(); return <span>{engine.t("common.actions.cancel")}</span>; }
  const view = render(<><LocalizationProvider engine={first}><Probe /></LocalizationProvider><LocalizationProvider engine={second}><Probe /></LocalizationProvider></>);
  await act(async () => { await first.initialize(); });
  expect(first.i18n.locale).toBe("en-XA");
  expect(second.i18n.locale).toBe("en");
  expect(view.getByText("Cancel")).toBeDefined();
});

test("old pending callback cannot update a replacement engine provider", async () => {
  let resolve!: (value: {}) => void;
  const first = createLocalization({ development: true, loadCatalog: () => new Promise((done) => { resolve = done; }) });
  const second = createLocalization();
  let activate!: ReturnType<typeof useLocalization>["activate"];
  function Probe() { const context = useLocalization(); activate = context.activate; return <span data-testid="status">{context.state.status}:{context.state.requestId}</span>; }
  const view = render(<LocalizationProvider engine={first}><Probe /></LocalizationProvider>);
  await act(async () => {});
  let pending!: ReturnType<typeof activate>;
  act(() => { pending = activate("en-XA"); });
  const staleActivate = activate;
  view.rerender(<LocalizationProvider engine={second}><Probe /></LocalizationProvider>);
  await act(async () => {});
  const expected = view.getByTestId("status").textContent;
  await act(async () => { resolve({}); await pending; });
  expect(view.getByTestId("status").textContent).toBe(expected);
  expect(first.getState().locale).toBe("en");
  await act(async () => { await staleActivate("en-XA"); });
  expect(view.getByTestId("status").textContent).toBe(expected);
});
