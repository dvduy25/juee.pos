'use client';

import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { useLanguage } from '@/i18n/language';

type Props = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'value' | 'defaultValue' | 'onChange' | 'step'> & {
  value?: string | number;
  defaultValue?: string | number | null;
  onAmountChange?: (value: string) => void;
  label?: ReactNode;
};

const format = (value: string) => value.replace(/\B(?=(\d{3})+(?!\d))/g, '.');

export function MoneyInput({ name, value, defaultValue, onAmountChange, label, min = 0, max = Number.MAX_SAFE_INTEGER,
  disabled, readOnly, form, ...props }: Props) {
  const { t } = useLanguage();
  const [stored, setStored] = useState(String(defaultValue ?? ''));
  const [edited, setEdited] = useState(false);
  const raw = value === undefined ? stored : String(value);
  const input = useRef<HTMLInputElement>(null);
  const caret = useRef<number>(null);
  const shown = format(raw);
  const number = Number(raw);
  const thousands = number * 1000;
  const suggest = label !== undefined && edited && !disabled && !readOnly && /^[1-9]\d{0,2}$/.test(raw) &&
    thousands >= Number(min) && thousands <= Number(max);

  function change(next: string) {
    setEdited(true);
    if (value === undefined) setStored(next);
    onAmountChange?.(next);
  }

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.setCustomValidity(raw && (!Number.isSafeInteger(number) || number < Number(min) || number > Number(max))
      ? t("Nhập số tiền từ {0} đến {1} đ.", format(String(min)), format(String(max))) : '');
    if (caret.current !== null && field === document.activeElement) {
      let position = 0;
      let digits = caret.current;
      while (position < shown.length && digits > 0) {
        if (shown[position] !== '.') digits--;
        position++;
      }
      field.setSelectionRange(position, position);
    }
    caret.current = null;
  });

  useLayoutEffect(() => {
    const owner = input.current?.form;
    if (!owner) return;
    const reset = () => {
      setEdited(false);
      if (value === undefined) setStored(String(defaultValue ?? ''));
    };
    owner.addEventListener('reset', reset);
    return () => owner.removeEventListener('reset', reset);
  }, [defaultValue, form, value]);

  const field = <>
    {name && <input type="hidden" name={name} value={raw} form={form} disabled={disabled}/>}
    <input {...props} ref={input} type="text" inputMode="numeric" form={form} disabled={disabled} readOnly={readOnly}
      value={shown} onChange={event => {
        const field = event.currentTarget;
        if (!/^[0-9.\s]*$/.test(field.value)) return;
        const leading = field.value.slice(0, field.selectionStart ?? field.value.length).replace(/\D/g, '');
        let next = field.value.replace(/\D/g, '');
        let digits = leading.length;
        // Backspace/Delete beside a separator should remove a digit.
        if (next === raw) {
          const kind = (event.nativeEvent as InputEvent).inputType;
          const index = kind === 'deleteContentBackward' ? digits - 1 : kind === 'deleteContentForward' ? digits : -1;
          if (index < 0 || index >= next.length) return;
          next = next.slice(0, index) + next.slice(index + 1);
          digits = index;
        }
        const normalized = next.replace(/^0+(?=\d)/, '');
        caret.current = Math.max(0, digits - (next.length - normalized.length));
        change(normalized);
      }}/>
  </>;
  if (label === undefined) return field;
  return <div className="money-price-field">
    <label>{label}{field}</label>
    {suggest && <button className="plain money-price-suggestion" type="button" onClick={() => {
      const next = String(thousands);
      input.current?.focus();
      caret.current = next.length;
      change(next);
    }}>{t("Dùng {0} đ", format(String(thousands)))}</button>}
  </div>;
}
