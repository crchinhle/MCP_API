import { Alert, Button, DatePicker } from 'antd';
import type { ComponentProps } from 'react';
import { useState } from 'react';

import {
  formatIsoDateFull,
  rangeForPreset,
  validateDateRange,
  type DateRangeValue,
  type StatisticsPreset,
} from '../../application/statistics/statisticsQueries';

type RangePickerValue = Exclude<
  ComponentProps<typeof DatePicker.RangePicker>['value'],
  undefined
>;

const PRESET_OPTIONS: readonly {
  readonly key: Exclude<StatisticsPreset, 'custom'>;
  readonly label: string;
}[] = [
  { key: '7d', label: '7 ngày' },
  { key: '30d', label: '30 ngày' },
  { key: '90d', label: '90 ngày' },
  { key: 'ytd', label: 'Năm nay' },
];

export interface StatisticsDateFilterProps {
  readonly preset: StatisticsPreset;
  readonly range: DateRangeValue;
  readonly onChange: (nextPreset: StatisticsPreset, nextRange: DateRangeValue) => void;
  readonly serverError?: string | null;
  readonly isFetching?: boolean;
}

export function StatisticsDateFilter({
  preset,
  range,
  onChange,
  serverError,
  isFetching = false,
}: StatisticsDateFilterProps) {
  const [pickerValue, setPickerValue] = useState<RangePickerValue>(null);
  const [clientError, setClientError] = useState<string | null>(null);

  const handlePresetClick = (nextPreset: Exclude<StatisticsPreset, 'custom'>) => {
    setClientError(null);
    setPickerValue(null);
    onChange(nextPreset, rangeForPreset(nextPreset));
  };

  const handleRangeChange: NonNullable<
    ComponentProps<typeof DatePicker.RangePicker>['onChange']
  > = (values) => {
    setPickerValue(values);
    if (!values || !values[0] || !values[1]) {
      setClientError(null);
      return;
    }
    const nextFrom = values[0].format('YYYY-MM-DD');
    const nextTo = values[1].format('YYYY-MM-DD');
    const validationError = validateDateRange(nextFrom, nextTo);
    if (validationError) {
      setClientError(validationError);
      return;
    }
    setClientError(null);
    onChange('custom', { from: nextFrom, to: nextTo });
  };

  const rangeError = clientError ?? serverError ?? null;

  return (
    <div className="statistics-filter-wrap">
      <div
        aria-label="Bộ lọc khoảng thời gian thống kê"
        className="statistics-filter-bar"
        role="group"
      >
        <div className="statistics-preset-group" role="group" aria-label="Chọn nhanh khoảng ngày">
          {PRESET_OPTIONS.map((option) => {
            const active = preset === option.key;
            return (
              <Button
                key={option.key}
                type={active ? 'primary' : 'default'}
                aria-pressed={active}
                onClick={() => handlePresetClick(option.key)}
              >
                {option.label}
              </Button>
            );
          })}
        </div>

        <div className="statistics-range-picker">
          <DatePicker.RangePicker
            aria-label="Chọn khoảng ngày tùy chỉnh"
            format="DD/MM/YYYY"
            placeholder={['Từ ngày', 'Đến ngày']}
            value={pickerValue}
            onChange={handleRangeChange}
          />
        </div>

        <span className="statistics-range-caption" aria-live="polite">
          {formatIsoDateFull(range.from)} – {formatIsoDateFull(range.to)}
          {isFetching ? ' · Đang cập nhật...' : ''}
        </span>
      </div>

      {rangeError ? (
        <Alert
          className="statistics-range-error"
          type="error"
          showIcon
          role="alert"
          title={rangeError}
        />
      ) : null}
    </div>
  );
}
