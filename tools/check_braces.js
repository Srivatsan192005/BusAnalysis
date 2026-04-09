const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'server.js');
const src = fs.readFileSync(file, 'utf8');

const pairs = { '{': '}', '[': ']', '(': ')' };
const open = Object.keys(pairs);
const close = Object.values(pairs);

const stack = [];
const errors = [];

for (let i = 0; i < src.length; i++) {
  const ch = src[i];
  const line = src.slice(0, i).split('\n').length;

  if (open.includes(ch)) stack.push({ch, i, line});
  if (close.includes(ch)) {
    const expected = pairs[stack.length ? stack[stack.length-1].ch : '?'];
    if (stack.length === 0 || expected !== ch) {
      errors.push({pos: i, ch, line, expected});
    } else {
      stack.pop();
    }
  }
}

if (stack.length === 0 && errors.length === 0) {
  console.log('All braces are balanced.');
  process.exit(0);
} else {
  console.error('Brace issues found:');
  stack.forEach(s => console.error(`Unclosed '${s.ch}' at line ${s.line}`));
  errors.forEach(e => console.error(`Unexpected '${e.ch}' at line ${e.line} (expected ${e.expected})`));
  process.exit(2);
}
