import { useId, useState } from 'react';
import type { LoopsApi, LoopsList } from './loops-types.ts';
import type { StatusLineWords } from './one-memory.tsx';
import { SettingInPlace } from './setting-in-place.tsx';
import './memory-list.css';

const NAME = 'Limit for all loops';

type AllLoopsLimitProps = StatusLineWords & {
  all: LoopsList['all'];
  creditUsd: number | undefined; // undefined until it is read
  api: LoopsApi;
  readAgain(): Promise<void>;
  onLoginEnded(): void;
  noteForm(isOpen: boolean): void;
};

/** What all loops may cost in a month, and how much of it is used. */
export function AllLoopsLimit(props: AllLoopsLimitProps) {
  const { all, creditUsd, api, ...page } = props;
  return (
    <>
      <h2 className="memory-list-heading">{NAME}</h2>
      <SettingInPlace
        {...page}
        name={NAME}
        sentence={all.line}
        openWord="Change"
        fields={(isSaving) => (
          <LimitField first={all.limitUsd} creditUsd={creditUsd} isSaving={isSaving} />
        )}
        lastRead={all}
        save={(values) => api.setLimitForAll(Number(values.get('usd')))}
        showsSaved={(values) => Number(values.get('usd')) === all.limitUsd}
      />
    </>
  );
}

type LimitFieldProps = { first: number; creditUsd: number | undefined; isSaving: boolean };

/** Keeps what it began with when the limit is read anew meanwhile. */
function LimitField({ first, creditUsd, isSaving }: LimitFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const [usd, setUsd] = useState(String(first));
  return (
    <div className="reminder-form-part">
      <label className="reminder-form-label" htmlFor={id}>
        Dollars a month for all loops
      </label>
      <input
        id={id}
        className="reminder-form-field"
        type="number"
        name="usd"
        inputMode="numeric"
        required
        min={1}
        max={creditUsd}
        step={1}
        aria-describedby={hintId}
        // The wheel would change the amount in a field that has the focus. The form takes it, so that
        // Escape still closes the setting.
        onWheel={({ currentTarget }) => {
          if (currentTarget !== document.activeElement) return;
          currentTarget.form?.focus({ preventScroll: true, focusVisible: false });
        }}
        value={usd}
        readOnly={isSaving}
        onChange={(event) => setUsd(event.target.value)}
      />
      <p id={hintId} className="reminder-form-hint">
        What loops use is not there for chats.
      </p>
    </div>
  );
}
