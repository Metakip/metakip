import { type HeadingSyntax, parseEditorHeadingSyntax } from './headingSyntax';

export type OutlineRequest = { generation: number; markdown: string };
export type OutlineResponse = { generation: number; headings: HeadingSyntax[] };

self.onmessage = ({ data }: MessageEvent<OutlineRequest>) => {
  const { generation, markdown } = data;
  self.postMessage({
    generation,
    headings: parseEditorHeadingSyntax(markdown),
  } satisfies OutlineResponse);
};
