import { describe, expect, it } from 'vitest';
import { reminderDates } from './reminders';

describe('reminderDates (call 4)', () => {
  const d = { date: '2099-12-20', lateUntil: null };
  it('d2 alone, and again on the day', () => {
    expect(reminderDates(d, 'd2', 'none', '2099-12-01')).toEqual(['2099-12-18']);
    expect(reminderDates(d, 'd2', 'day', '2099-12-01')).toEqual(['2099-12-18', '2099-12-20']);
  });
  it('late: the day, then every 3 days through late collection', () => {
    expect(reminderDates({ date: '2099-12-20', lateUntil: '2099-12-29' }, 'd1', 'late', '2099-12-01')).toEqual(['2099-12-19', '2099-12-20', '2099-12-23', '2099-12-26', '2099-12-29']);
  });
  it('a date already past becomes today; duplicate dates collapse', () => {
    expect(reminderDates(d, 'd7', 'none', '2099-12-17')).toEqual(['2099-12-17']);
    expect(reminderDates(d, 'd7', 'day', '2099-12-20')).toEqual(['2099-12-20']);
  });
  it('immediate is today', () => {
    expect(reminderDates(d, 'immediate', 'day', '2099-12-10')).toEqual(['2099-12-10', '2099-12-20']);
  });
  it('a past distribution has none', () => {
    expect(reminderDates(d, 'd2', 'day', '2099-12-21')).toEqual([]);
    expect(reminderDates({ date: '2099-12-20', lateUntil: '2099-12-25' }, 'd2', 'none', '2099-12-21')).toEqual([]);
  });
});
