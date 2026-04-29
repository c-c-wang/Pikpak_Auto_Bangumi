export type JimakuSortField = 'name' | 'size' | 'date';
export type JimakuSortOrder = 'asc' | 'desc';

export interface JimakuRow {
  name: string;
  sizeBytes: number;
  publishLabel: string;
  mappingConfidence: number;
  sizeLabel?: string;
  extension?: string;
  mappingState?: string;
}

export interface JimakuUiSettings {
  preferredNameDisplay: 'japanese' | 'english' | 'romaji';
  defaultTableSort: JimakuSortField;
  defaultTableSortOrder: JimakuSortOrder;
  uiLanguage: 'en' | 'ja' | 'zh-CN';
}

const DEFAULT_SETTINGS: JimakuUiSettings = {
  preferredNameDisplay: 'japanese',
  defaultTableSort: 'date',
  defaultTableSortOrder: 'asc',
  uiLanguage: 'en',
};

function ageScore(label: string): number {
  const match = label.trim().match(/^(\d+)\s*(分钟|小時|小时|天|周|週|minute|minutes|hour|hours|day|days)/i);
  if (!match) {
    return Number.POSITIVE_INFINITY;
  }

  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit.includes('分钟') || unit.includes('minute')) return value / (60 * 24);
  if (unit.includes('小') || unit.includes('hour')) return value / 24;
  if (unit.includes('天') || unit.includes('day')) return value;
  if (unit.includes('周') || unit.includes('週')) return value * 7;
  return Number.POSITIVE_INFINITY;
}

export function sortJimakuRows(rows: JimakuRow[], field: JimakuSortField, order: JimakuSortOrder): JimakuRow[] {
  const sorted = [...rows].sort((left, right) => {
    if (field === 'name') {
      return left.name.localeCompare(right.name);
    }
    if (field === 'size') {
      return left.sizeBytes - right.sizeBytes;
    }
    return ageScore(left.publishLabel) - ageScore(right.publishLabel);
  });

  return order === 'desc' ? sorted.reverse() : sorted;
}

export function mergeJimakuSettings(partial?: Partial<JimakuUiSettings> | null): JimakuUiSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...(partial ?? {}),
  };
}