import { fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { latinDigits, NumberInput } from './inputs';

describe('latinDigits', () => {
  it('converts Arabic-Indic and Persian digits and decimal separator', () => {
    expect(latinDigits('٣٫٥')).toBe('3.5');
    expect(latinDigits('۱۲')).toBe('12');
  });
});

describe('NumberInput', () => {
  it('typing Arabic-Indic digits yields Latin value', () => {
    let latest = '';
    function Host() {
      const [v, setV] = useState('');
      latest = v;
      return <NumberInput value={v} onValueChange={setV} data-testid="n" />;
    }
    const { getByTestId } = render(<Host />);
    fireEvent.change(getByTestId('n'), { target: { value: '٣٫٥' } });
    expect(latest).toBe('3.5');
  });
});
