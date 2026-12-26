import { expect, test } from 'bun:test';
import { appleScriptString, macAlertWith } from './notify';

test('a title becomes an AppleScript string that quotes and backslashes cannot break out of', () => {
  expect(appleScriptString('A "quoted" \\ title')).toBe('"A \\"quoted\\" \\\\ title"');
});

test('a Mac shows a plain notification; another OS has none', async () => {
  const calls: string[][] = [];
  const alert = macAlertWith(async (argv) => (calls.push(argv), true), 'darwin');
  expect(alert.available()).toBe(true);
  expect(macAlertWith(async () => true, 'win32').available()).toBe(false);
  await alert.deliver('Oppi · Note', 'A "quoted" title');
  expect(calls).toEqual([['osascript', '-e', 'display notification "A \\"quoted\\" title" with title "Oppi · Note"']]);
});
