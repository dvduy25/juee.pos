'use client';

import { useRef, useState, type KeyboardEvent } from 'react';

const codeLength = 6;

export function VerificationCodeInput({ name, label, autoFocus }: { name: string; label: string; autoFocus?: boolean }) {
  const [digits, setDigits] = useState<string[]>(() => Array.from({ length: codeLength }, () => ''));
  const inputs = useRef<(HTMLInputElement | null)[]>([]);

  function focusDigit(index: number) {
    inputs.current[index]?.focus();
  }

  function enterDigits(index: number, value: string) {
    const entered = value.replace(/[^0-9]/g, '').slice(0, codeLength);
    if (value && !entered) return;

    // A complete pasted or autofilled code replaces the whole row from any box.
    const start = entered.length === codeLength ? 0 : index;
    const replacement = entered.slice(0, codeLength - start);
    const changedDigits = replacement ? replacement.split('') : [''];
    setDigits(current => {
      const next = [...current];
      next.splice(start, changedDigits.length, ...changedDigits);
      return next;
    });
    if (replacement) focusDigit(Math.min(start + replacement.length, codeLength - 1));
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Backspace' && !digits[index] && index > 0) {
      event.preventDefault();
      enterDigits(index - 1, '');
      focusDigit(index - 1);
    }
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      focusDigit(index - 1);
    }
    if (event.key === 'ArrowRight' && index < codeLength - 1) {
      event.preventDefault();
      focusDigit(index + 1);
    }
  }

  return <fieldset className="admin-code-field">
    <legend>{label}</legend>
    <div className="admin-code-grid">
      {digits.map((digit, index) => <input key={index} className="admin-code-digit" ref={input => { inputs.current[index] = input; }}
        type="text" inputMode="numeric" pattern="[0-9]" maxLength={codeLength} value={digit} required
        aria-label={`Chữ số ${index + 1} trên ${codeLength}`} autoComplete={index === 0 ? 'one-time-code' : 'off'}
        autoFocus={index === 0 && autoFocus} onFocus={event => event.currentTarget.select()} onClick={event => event.currentTarget.select()}
        onChange={event => enterDigits(index, event.currentTarget.value)} onKeyDown={event => navigate(event, index)}
        onPaste={event => {
          event.preventDefault();
          const pasted = event.clipboardData.getData('text/plain');
          if (pasted) enterDigits(index, pasted);
        }}/>)}
    </div>
    <input type="hidden" name={name} value={digits.join('')}/>
  </fieldset>;
}
