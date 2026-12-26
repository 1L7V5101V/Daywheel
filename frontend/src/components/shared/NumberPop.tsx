import { memo, useState } from 'react';

/**
 * Digit-by-digit spring number transition adapted from
 * liquid-glass/src/components/ui/number-pop.tsx (MIT).
 *
 * Accepts either a formatted string (`text`) or a numeric `value` with Intl options.
 * Only digits that actually changed animate; shared leading characters and non-digits
 * stay anchored, and rapid consecutive updates (< 150ms) write plainly without flicker.
 */
const SCRUB_MS = 150;
const DIGIT = /\d/;
const defaultFormatter = new Intl.NumberFormat();
const now = () => (typeof performance === 'undefined' ? 0 : performance.now());

export type NumberPopProps = {
  value?: number;
  text?: string;
  locales?: Intl.LocalesArgument;
  format?: Intl.NumberFormatOptions;
  className?: string;
};

export default memo(function NumberPop({ value, text, locales, format, className }: NumberPopProps) {
  const formatted = text ?? (value !== undefined ? (locales || format ? new Intl.NumberFormat(locales, format) : defaultFormatter).format(value) : '');
  const [pair, setPair] = useState({ from: formatted, to: formatted, turn: 0, at: 0, still: true });

  if (pair.to !== formatted) {
    const at = now();
    setPair({
      from: pair.to,
      to: formatted,
      turn: pair.turn + 1,
      at,
      still: at - pair.at < SCRUB_MS,
    });
  }

  const { from, to } = pair;
  const moving = !pair.still && from !== to;
  const classes = className ? `number-pop ${className}` : 'number-pop';
  if (!moving) return <span className={classes}>{to}</span>;

  let same = 0;
  while (same < from.length && same < to.length && from[same] === to[same]) same++;

  return (
    <span className={classes}>
      {/* Decorative glyphs must not duplicate the current value when read or copied. */}
      <span key={pair.turn} aria-hidden="true" className="t-digit-group is-animating">
        {Array.from(to, (ch, i) => {
          if (i < same || !DIGIT.test(ch)) {
            return <span key={i} className="t-digit" data-same="" data-glyph={ch} />;
          }
          const fromEnd = to.length - 1 - i;
          const old = from[from.length - (to.length - i)];
          return (
            <span
              key={i}
              className="t-digit-slot"
              data-stagger={fromEnd === 1 ? '1' : fromEnd === 0 ? '2' : undefined}
            >
              {old && DIGIT.test(old) && <span className="t-digit-old" data-glyph={old} />}
              <span className="t-digit" data-glyph={ch} />
            </span>
          );
        })}
      </span>
      <span className="sr-only">{to}</span>
    </span>
  );
});
