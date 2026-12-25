import './marker.css';

/** Where what the model holds of the chat changes. What stands above it stays as it was. */
export function Marker({ sentence }: { sentence: string }) {
  return <p className="marker">{sentence}</p>;
}
