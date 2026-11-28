import type { EnrichedPositionDto } from '@crypto-futures-sim/shared';
import {
  LineStyle,
  type CreatePriceLineOptions,
  type IPriceLine,
} from 'lightweight-charts';

export type PositionPriceLineKey = 'entry' | 'liq' | 'tp' | 'sl';

export type PositionPriceLineSource = Pick<
  EnrichedPositionDto,
  'side' | 'entryPrice' | 'liquidationPrice' | 'takeProfitPrice' | 'stopLossPrice'
>;

export interface ManagedPriceLineEntry {
  line: IPriceLine;
  spec: CreatePriceLineOptions;
}

export type ManagedPriceLineMap = Map<PositionPriceLineKey, ManagedPriceLineEntry>;

export interface PriceLineSeriesTarget {
  createPriceLine: (options: CreatePriceLineOptions) => IPriceLine;
  removePriceLine: (line: IPriceLine) => void;
}

export type PriceLineSpecMap = Map<PositionPriceLineKey, CreatePriceLineOptions>;

function isPriceLineSpecEqual(
  a: CreatePriceLineOptions,
  b: CreatePriceLineOptions,
): boolean {
  return (
    a.price === b.price &&
    a.color === b.color &&
    a.lineWidth === b.lineWidth &&
    a.lineStyle === b.lineStyle &&
    a.axisLabelVisible === b.axisLabelVisible &&
    a.title === b.title
  );
}

export function buildPositionPriceLineSpecs(
  position: PositionPriceLineSource | null,
): PriceLineSpecMap {
  const specs: PriceLineSpecMap = new Map();
  if (!position) return specs;

  specs.set('entry', {
    price: position.entryPrice,
    color: '#F0B90B',
    lineWidth: 1,
    lineStyle: LineStyle.Solid,
    axisLabelVisible: true,
    title: `진입가 (${position.side})`,
  });

  if (position.liquidationPrice > 0) {
    specs.set('liq', {
      price: position.liquidationPrice,
      color: '#F6465D',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: '청산가 (Liq)',
    });
  }

  if (position.takeProfitPrice !== null) {
    specs.set('tp', {
      price: position.takeProfitPrice,
      color: '#0ECB81',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: '익절 (TP)',
    });
  }

  if (position.stopLossPrice !== null) {
    specs.set('sl', {
      price: position.stopLossPrice,
      color: '#F97316',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: '손절 (SL)',
    });
  }

  return specs;
}

export function reconcilePositionPriceLines(
  series: PriceLineSeriesTarget,
  managedLines: ManagedPriceLineMap,
  position: PositionPriceLineSource | null,
): void {
  const nextSpecs = buildPositionPriceLineSpecs(position);

  for (const [key, entry] of managedLines.entries()) {
    if (!nextSpecs.has(key)) {
      series.removePriceLine(entry.line);
      managedLines.delete(key);
    }
  }

  for (const [key, nextSpec] of nextSpecs.entries()) {
    const existing = managedLines.get(key);
    if (existing) {
      if (!isPriceLineSpecEqual(existing.spec, nextSpec)) {
        existing.line.applyOptions(nextSpec);
        existing.spec = nextSpec;
      }
    } else {
      const line = series.createPriceLine(nextSpec);
      managedLines.set(key, { line, spec: nextSpec });
    }
  }
}
