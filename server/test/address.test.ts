import { describe, expect, it } from 'vitest';
import { AddressFilter, addressTerms, addressedRecently, mentionsAddress, namesSaidByUser, stripAddress } from '../src/ai/address.js';

const T = addressTerms('Akshay');
const strip = (s: string) => stripAddress(s, T);

describe('stripAddress', () => {
  it('removes address words at the start / end of a sentence', () => {
    expect(strip('ठीक है सर, अभी खोलता हूँ।')).toBe('ठीक है, अभी खोलता हूँ।');
    expect(strip('जी सर।')).toBe('जी।');
    expect(strip('Sir, it is 5 pm.')).toBe('It is 5 pm.');
    expect(strip('Paris hai, Akshay.')).toBe('Paris hai.');
    expect(strip('Yes sir, done.')).toBe('Yes, done.');
    expect(strip('मुझे पक्का नहीं पता, सर।')).toBe('मुझे पक्का नहीं पता।');
    expect(strip('जी अक्षय, अभी चलाता हूँ।')).toBe('जी, अभी चलाता हूँ।');
    expect(strip('Ho gaya, Akshay! Aur kuch?')).toBe('Ho gaya! Aur kuch?');
    expect(strip('Akshay, tumhara reminder 7 baje ka hai.')).toBe('Tumhara reminder 7 baje ka hai.');
  });

  it('never touches the name inside a sentence', () => {
    expect(strip('Akshay ke liye reminder laga diya.')).toBe('Akshay ke liye reminder laga diya.');
    expect(strip('Sir Isaac Newton ne gravity samjhayi.')).toBe('Sir Isaac Newton ne gravity samjhayi.');
    expect(strip('सरकार ने नया नियम बनाया।')).toBe('सरकार ने नया नियम बनाया।');
    expect(strip('The desire to succeed.')).toBe('The desire to succeed.');
  });

  it('leaves clean grammar (no stray comma or double space)', () => {
    const out = strip('Okay sir , , main  abhi karta hoon, sir.');
    expect(out).not.toMatch(/ ,|,,|\s{2}|,\./);
  });
});

describe('streaming filter', () => {
  it('filters sentence by sentence when the user was addressed recently', () => {
    const f = new AddressFilter(T, true);
    const parts = ['ठीक है ', 'सर, अभी ', 'खोलता हूँ। Aur ', 'kuch, sir?'];
    const out = parts.map((p) => f.push(p)).join('') + f.flush();
    expect(out).toBe('ठीक है, अभी खोलता हूँ। Aur kuch?');
  });

  it('passes through untouched when not active', () => {
    const f = new AddressFilter(T, false);
    expect(f.push('जी सर। ') + f.flush()).toBe('जी सर। ');
  });

  it('activates only after an address in the last 3 replies', () => {
    expect(addressedRecently(['Paris.', 'जी सर, हो गया।', '5 baje.'], T)).toBe(true);
    expect(addressedRecently(['जी सर।', 'Paris.', '5 baje.', 'Ho gaya.'], T)).toBe(false);
    expect(mentionsAddress('Hello Akshay!', T)).toBe(true);
  });
});

describe('names the user said himself', () => {
  it('are treated as address words too', () => {
    expect(namesSaidByUser(['mera naam Rohit hai', 'my name is Sam'])).toEqual(['Rohit', 'Sam']);
    expect(namesSaidByUser(['मेरा नाम रोहित है'])).toEqual(['रोहित']);
    expect(namesSaidByUser(['mera naam kya hai?'])).toEqual([]);
    const t = addressTerms('Akshay', ['Rohit']);
    expect(stripAddress('Theek hai, Rohit.', t)).toBe('Theek hai.');
  });
});
