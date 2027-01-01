// Splits speech into words, and treats spoken and written numbers as the same: "fourteen" and "14", "twenty-three eighty-seven" and "2387".
const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = ["", "", ..."twenty thirty forty fifty sixty seventy eighty ninety".split(" ")];

/** [{ word, start, end }]. Start and end are places in the text. A run of number words becomes one word. */
export function splitWords(text) {
  const raw = [...text.matchAll(/[\p{L}\p{N}]+(?:['\u2019]\p{L}+)?/gu)].map((m) => ({ word: m[0].toLowerCase().replace("\u2019", "'"), start: m.index, end: m.index + m[0].length }));
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    let k = i, digits = "", lastTens = false;
    for (; k < raw.length; k += 1) {
      const { word } = raw[k];
      const one = word === "oh" && digits ? 0 : ONES.indexOf(word), ten = TENS.indexOf(word);
      if (ten > 1) digits += `${ten}0`;
      else if (one >= 0) digits = lastTens && one > 0 && one < 10 ? digits.slice(0, -1) + one : digits + one;
      else if (word === "hundred" && digits && !/^(and)?$/.test(raw[k + 1]?.word ?? "") && (ONES.includes(raw[k + 1].word) || TENS.includes(raw[k + 1].word))) {
        if (ONES.indexOf(raw[k + 1].word) >= 0 && ONES.indexOf(raw[k + 1].word) < 10) digits += "0";
        lastTens = false;
        continue;
      } else if (word === "hundred" && digits) digits += "00";
      else break;
      lastTens = ten > 1;
    }
    if (k > i) {
      out.push({ word: digits, start: raw[i].start, end: raw[k - 1].end });
      i = k - 1;
    } else out.push(raw[i]);
  }
  return out;
}
export const wordList = (text) => splitWords(text).map((w) => w.word);
