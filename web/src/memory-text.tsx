import { withCodes } from './shown-characters.ts';
import './memory-text.css';

/** The text of a memory, a topic or a chat's name. Nothing of it is drawn outside its own box. */
export function MemoryText({ text, isQuoted = false }: { text: string; isQuoted?: boolean }) {
  // Quotes inside the call would count as something to see in a text that has nothing.
  const shown = withCodes(text);
  return (
    <bdi className="memory-text" translate="no">
      {isQuoted ? `“${shown}”` : shown}
    </bdi>
  );
}
