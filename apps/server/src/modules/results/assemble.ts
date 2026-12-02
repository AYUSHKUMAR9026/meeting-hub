import type { MeetingDocumentResponse, GenerationInfo } from '@meeting-hub/contracts';
import { speakerTitle } from '@meeting-hub/contracts';
import { timecode, type ExportBlock } from '../exports';
import { meetingDateTime } from './policy';

export function assemblePdf(input: {
  projectName: string;
  title: string;
  date: Date;
  timezone: string;
  durationMs: number | null;
  participants: string[];
  document: NonNullable<MeetingDocumentResponse['document']>;
  generation?: GenerationInfo;
  transcript?: { startMs: number; speaker: string; text: string }[];
}): ExportBlock[] {
  const blocks: ExportBlock[] = [];
  const add = (text: string, level?: 1 | 2) => blocks.push({ text, ...(level ? { level } : {}) });
  add(input.projectName, 1);
  add(input.title, 1);
  add('Date: ' + meetingDateTime(input.date, input.timezone));
  add('Duration: ' + (input.durationMs === null ? 'Unavailable' : timecode(input.durationMs)));
  add('Participants: ' + (input.participants.join(', ') || 'None listed'));
  add('Summary', 2);
  add(input.document.summary.paragraph);
  for (const bullet of input.document.summary.bullets) add('• ' + bullet);
  if (!input.document.decisions.length && !input.document.actionItems.length)
    add('No decisions or action items were identified.');
  for (const [heading, items] of [
    ['Decisions', input.document.decisions],
    ['Action items', input.document.actionItems],
  ] as const) {
    if (!items.length) continue;
    add(heading, 2);
    for (const item of items) {
      add(speakerTitle(item) + ' — ' + item.status);
      add(item.description);
      if ('rationale' in item && item.rationale) add(item.rationale);
      if ('ownerName' in item)
        add(
          'Owner: ' +
            (item.ownerName ?? 'Unassigned') +
            ' | Due: ' +
            (item.dueDate ?? 'No due date'),
        );
      if (item.citations.length)
        add(
          'Citations: ' +
            item.citations
              .map((c) => (c.speaker ?? 'Speaker') + ' ' + timecode(c.startMs))
              .join(', '),
        );
    }
  }
  if (input.transcript) {
    add('Transcript appendix', 2);
    for (const cue of input.transcript)
      add(`[${timecode(cue.startMs)}] ${cue.speaker}: ${cue.text}`);
  }
  const g = input.generation;
  if (g) {
    if (g.testData)
      blocks.push({ text: 'TEST DATA (fake provider)', color: '#b91c1c', footer: true });
    const speech =
      g.speechDurationMs === null ? 'unavailable' : `${(g.speechDurationMs / 1000).toFixed(1)} s`;
    blocks.push({
      text: `Transcription: ${g.transcription.provider} (${g.transcription.model}) | LLM: ${g.llm.provider} (${g.llm.model})${g.status === 'no_speech' || g.status === 'insufficient_speech' ? ' — not called' : ''} | Words: ${g.wordCount ?? 'unavailable'} | Speech: ${speech}`,
      footer: true,
    });
  }
  return blocks;
}
