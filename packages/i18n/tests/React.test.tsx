import { GlobalRegistrator } from "@happy-dom/global-registrator";
GlobalRegistrator.register();
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { createLocalization } from "../src";
import { LocalizationProvider, useLocalization } from "../src/react";
afterEach(cleanup);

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
