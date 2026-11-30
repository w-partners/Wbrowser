// evalguard.js — `eval` is for reading. Refuse code that clicks, fills or submits.
//
// 🔴 Every other input path is human-shaped (human.js), and eval was the way round it: one line
//    of element.click() skips the pointer, the key timing and the visibility check, and fires an
//    event the page can see is untrusted.
// 🔵 ponytail: an assignment to .value of any object is refused (text cannot tell a field from a
//    plain object), and a request the code makes itself (fetch) is not looked at.
// 🔵 ponytail: this reads the text of the code, so code written to hide what it does gets past.
//    It stops the ordinary shortcut. Chrome's throwOnSideEffect would be airtight, but it refuses
//    plain reads too (any getter it does not know to be pure).
const RULES = [
  [/(?:\.|\?\.)\s*(?:click|submit|requestSubmit|dispatchEvent|execCommand|setRangeText)\s*(?:\?\.)?\(/, 'calls click/submit/dispatchEvent'],
  [/\[\s*(['"`])(?:click|submit|requestSubmit|dispatchEvent|execCommand|setRangeText)\1\s*\]\s*(?:\?\.)?\(/, 'calls click/submit/dispatchEvent'],
  [/(?:\.|\?\.)\s*(?:value|checked|selected|selectedIndex|files)\s*(?:[-+*/|&?]{0,2})=(?![=>])/, 'sets a field'],
  [/\[\s*(['"`])(?:value|checked|selected|selectedIndex|files)\1\s*\]\s*=(?![=>])/, 'sets a field'],
  [/(?:contenteditable|textbox|activeElement|textarea)[\s\S]*\.\s*(?:innerText|textContent|innerHTML|outerHTML)\s*\+?=(?![=>])/i, 'sets a field'],
  [/getOwnPropertyDescriptor\s*\([^)]*(['"`])(?:value|checked|files)\1/, 'takes a field\'s native setter'],
  [/(?:HTML\w*Element|Element|EventTarget)\s*\.\s*prototype\s*\.\s*(?:click|submit|requestSubmit|dispatchEvent)\b/, 'takes click/submit off the prototype'],
];

// null = fine to run; otherwise what it does.
function inputReason(code) {
  for (const [re, why] of RULES) if (re.test(String(code))) return why;
  return null;
}

function refuse(code) {
  const why = inputReason(code);
  if (!why) return;
  const err = new Error(`eval: this code ${why}. eval only reads — use click, type, press or upload, which move and type like a person. Nothing ran.`);
  err.status = 400;
  throw err;
}

module.exports = { inputReason, refuse };
