import './working-line.css';

type WorkingLineProps = {
  // The connection is lost, so nobody knows how the work goes on.
  isStill: boolean;
};

// Stands where the reply's next words will come, and shows that the reply is being worked on.
export function WorkingLine({ isStill }: WorkingLineProps) {
  return (
    <p className="working-line" data-still={isStill || undefined}>
      <span className="working-line-drawing" aria-hidden="true">
        <span className="working-line-stroke" />
        <span className="working-line-stroke" />
        <span className="working-line-stroke" />
        {!isStill && <span className="working-line-point" />}
      </span>
      {!isStill && <span className="visually-hidden working-line-word">Working</span>}
    </p>
  );
}
