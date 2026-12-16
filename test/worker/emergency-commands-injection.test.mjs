// REL-2823-02：应急命令生成器把外部可控的 machineName 拼进 PowerShell 文本，
// 换行/控制符必须被中和，不能顶出注释行变成可执行行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { getEmergencyCommands, sanitizeProfileName } from '../../lib/emergency-commands.js';

test('REL-2823-02：machine 中的换行/控制符被中和，注入不出现在独立可执行行', () => {
  const payloads = [
    'foo\nStart-Process calc.exe',
    'foo\r\nStart-Process calc.exe',
    'foo\u2028Start-Process calc.exe', // Unicode LINE SEPARATOR
    'foo\u2029Start-Process calc.exe', // Unicode PARAGRAPH SEPARATOR
    'foo\u0085Start-Process calc.exe', // NEL
    'a\tb\x00c',
  ];
  for (const machine of payloads) {
    const cmds = getEmergencyCommands(machine, 'desktop');
    assert.equal(cmds.length, 3);
    for (const c of cmds) {
      // 不允许出现被顶出来的可执行行（注入内容出现在行首且非注释）
      const execInjected = c.cmd
        .split('\n')
        .some((line) => /^\s*Start-Process\s+calc/i.test(line));
      assert.equal(execInjected, false, `注入未被中和：${JSON.stringify(c.cmd)}`);
      // 不允许残留回车 / Unicode 行分隔符 / NUL
      assert.equal(/[\r\u2028\u2029\u0085\x00]/.test(c.cmd), false, `残留控制符：${JSON.stringify(c.cmd)}`);
      // desc 也不应含原始换行（避免 UI 文本断行注入）
      assert.equal(/[\r\n\u2028\u2029\x00]/.test(c.desc), false, `desc 残留换行：${JSON.stringify(c.desc)}`);
    }
  }
});

test('REL-2823-02：正常中文/身份名 machine 仍原样保留', () => {
  const name = 'worker-1-工作站';
  const cmds = getEmergencyCommands(name, 'desk');
  assert.ok(cmds[0].cmd.includes(name), '正常 machine 名应出现在命令文本中');
  assert.ok(cmds[0].desc.includes(name), '正常 machine 名应出现在 desc 中');
  // 结构未被破坏：三条命令都在
  assert.deepEqual(cmds.map((c) => c.id), ['start-dsh', 'tail-log', 'rollback-pkg']);
});

test('v2.10.0（P0-04）：profile 只允许白名单字符，穿越/弯引号/斜杠一律回退 desktop', () => {
  const bad = [
    'desk\u2019 ; calc',
    'desk\u2018',
    'desk\u201A\u201B',
    '..\\evil',
    '../../escape',
    'a/b',
    'a\\\\b',
    '.',
    '..',
    '.hidden',
    'trail.',
    'CON',
    'nul',
    '',
    'x'.repeat(65),
  ];
  for (const p of bad) {
    assert.equal(sanitizeProfileName(p), 'desktop', `应回退 desktop：${JSON.stringify(p)}`);
  }
  assert.equal(sanitizeProfileName('desk'), 'desk');
  assert.equal(sanitizeProfileName('my-profile_2.0'), 'my-profile_2.0');
  const rb = getEmergencyCommands('m', '../../escape').find((c) => c.id === 'rollback-pkg');
  assert.match(rb.cmd, /\.dsh\\profiles\\desktop\\node_modules\\@wfcj/);
  assert.equal(rb.cmd.includes('escape'), false);
});
