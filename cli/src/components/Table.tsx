import React from 'react';
import { Box, Text } from 'ink';

// ── Types ──────────────────────────────────────────────────────────────────

type ColorFn<T> = (value: unknown, row: T) => string | undefined;

export interface Column<T extends Record<string, unknown>> {
  key: keyof T & string;
  label: string;
  width?: number;
  color?: string | ColorFn<T>;
  align?: 'left' | 'right';
}

export interface TableProps<T extends Record<string, unknown>> {
  columns: Column<T>[];
  data: T[];
  maxRows?: number;
  emptyText?: string;
}

// ── Component ──────────────────────────────────────────────────────────────

export function Table<T extends Record<string, unknown>>({
  columns,
  data,
  maxRows,
  emptyText = 'No data.',
}: TableProps<T>) {
  if (data.length === 0) {
    return <Text dimColor>  {emptyText}</Text>;
  }

  // Compute column widths: max(header, ...cells) + 2 padding
  const widths = columns.map(col => {
    const headerW = col.label.length;
    const maxCell = data.reduce((max, row) => {
      const val = String(row[col.key] ?? '');
      return Math.max(max, val.length);
    }, 0);
    return col.width ?? Math.max(headerW, maxCell) + 1;
  });

  const visible = maxRows ? data.slice(0, maxRows) : data;
  const overflow = maxRows && data.length > maxRows ? data.length - maxRows : 0;

  function resolveColor(col: Column<T>, value: unknown, row: T): string | undefined {
    if (!col.color) return undefined;
    if (typeof col.color === 'string') return col.color;
    return col.color(value, row);
  }

  return (
    <Box flexDirection="column">
      {/* Header */}
      <Box>
        {columns.map((col, i) => (
          <Box key={col.key} width={widths[i]}>
            <Text bold dimColor>{col.label}</Text>
          </Box>
        ))}
      </Box>

      {/* Rows */}
      {visible.map((row, ri) => (
        <Box key={ri}>
          {columns.map((col, ci) => {
            const val = row[col.key];
            const text = String(val ?? '');
            const color = resolveColor(col, val, row);
            return (
              <Box key={col.key} width={widths[ci]}>
                <Text color={color}>{text}</Text>
              </Box>
            );
          })}
        </Box>
      ))}

      {/* Overflow */}
      {overflow > 0 && (
        <Text dimColor>  ... {overflow} more</Text>
      )}
    </Box>
  );
}
