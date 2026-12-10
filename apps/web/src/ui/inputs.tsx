import { useCallback, type ChangeEvent, type InputHTMLAttributes } from 'react';
import { normalizeDigits } from '@bms/shared';

/** Arabic-Indic/Persian digits and Arabic separators to ASCII. */
export const latinDigits = (s: string): string => normalizeDigits(s);

/** Returns an onChange handler that rewrites the input's value to Latin digits before delegating. */
export function useLatinDigits(onValueChange: (value: string) => void) {
  return useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const converted = latinDigits(e.target.value);
      if (converted !== e.target.value) e.target.value = converted;
      onValueChange(converted);
    },
    [onValueChange],
  );
}

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> & {
  value: string;
  onValueChange: (value: string) => void;
};

/** Numeric text input: always LTR, always Latin digits. */
export function NumberInput({ value, onValueChange, ...rest }: Props) {
  const onChange = useLatinDigits(onValueChange);
  return <input {...rest} type="text" inputMode="decimal" dir="ltr" value={value} onChange={onChange} />;
}

/** Free text input: direction follows content (dir="auto"). Digits are left as typed. */
export function TextInput({ value, onValueChange, ...rest }: Props) {
  return <input {...rest} type="text" dir="auto" value={value} onChange={(e) => onValueChange(e.target.value)} />;
}
