import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";
import { Markdown } from "@agent-harness/app/features/markdown/Markdown";
import { RowView } from "@agent-harness/app/features/chat/PickerRow";
import { RowKind } from "@agent-harness/app/features/chat/PickerEntries";

releaseDom();
afterEach(cleanup);
test("visual blocks use unlabeled overlay controls and open a zoomable modal", async () => {
  const ui = render(<Markdown>{'$$\nx^2\n$$'}</Markdown>);
  const header = ui.container.querySelector('[data-slot=markdown-block-header]')!;
  expect(header.querySelector('span.font-mono')).toBeNull();
  expect(header.querySelectorAll('button')).toHaveLength(2);
  fireEvent.click(within(ui.container).getByRole('button', { name: 'Expand KaTeX' }));
  const modal = await waitFor(() => within(document.body).getByRole('dialog'));
  fireEvent.click(within(modal).getByRole('button', { name: 'Zoom in' }));
  expect(modal.querySelector('[data-slot=visual-content]')?.getAttribute('data-zoom')).toBe('1.25');
  fireEvent.click(within(modal).getByRole('button', { name: 'Reset view' }));
  expect(modal.querySelector('[data-slot=visual-content]')?.getAttribute('data-zoom')).toBe('1');
});

test.each([
  ['KaTeX', '$$\nx^2\n$$', 'latex', 'x^2'],
  ['Mermaid', '```mermaid\ngraph TD\nA --> B\n```', 'mermaid', 'graph TD\nA --> B\n'],
  ['Vega-Lite', '```vega-lite\n{"mark":"bar","data":{"values":[]}}\n```', 'json', '{"mark":"bar","data":{"values":[]}}\n'],
])('%s options show the original source in a CodeMirror dialog', async (type, text, language, source) => {
  const ui = render(<Markdown>{text}</Markdown>);
  fireEvent.click(within(ui.container).getByRole('button', { name: `${type} options` }));
  const menu = await within(document.body).findByRole('menu');
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Show source', 'Copy as code', 'Copy as image', 'Download image']);
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Show source' }));
  const dialog = await within(document.body).findByRole('dialog');
  await waitFor(() => expect(dialog.querySelector('[data-slot=markdown-code-editor]')?.getAttribute('data-language')).toBe(language));
  expect([...dialog.querySelectorAll('.cm-line')].map(line => line.textContent).join('\n')).toBe(source);
  expect(document.querySelectorAll('[role=dialog]')).toHaveLength(1);
});
test("Markdown images load only after the viewer is opened", async () => {
  const ui = render(<Markdown>{'![Example](https://example.com/image.png)'}</Markdown>);
  expect(document.querySelector('img')).toBeNull();
  fireEvent.click(within(ui.container).getByRole('button', { name: 'View image: Example' }));
  const modal = await waitFor(() => within(document.body).getByRole('dialog'));
  expect(modal.querySelector('img')?.getAttribute('src')).toBe('https://example.com/image.png');
});
test("a long picker label owns truncation and the tooltip trigger, separately from badges", () => {
  const name = 'principle-subtract-before-you-add-with-a-very-long-name';
  const ui = render(<RowView row={{ id: 'command:test', kind: RowKind.Command, name, namespace: null, description: 'description', hint: '[arguments]', badge: 'action', origin: 'plugin', confirm: false, path: '', requiredArguments: 0, selectable: true, reason: null }} />);
  const label = ui.container.querySelector('[data-slot=picker-item-label]')!;
  expect(label.textContent).toBe('/' + name);
  expect(label.classList.contains('fade-text')).toBe(true);
  expect(label.hasAttribute('data-base-ui-tooltip-trigger')).toBe(true);
  expect(label.textContent).not.toContain('plugin');
});
