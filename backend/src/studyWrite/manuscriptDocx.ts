import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} from 'docx';
import { renderClinicalAnonymizedText } from '../deid/publicationRenderer';
import { StudyWriteState } from '../types/studyWrite';
import { AttachmentSummary, getAttachmentFile } from './attachments';
import { CARE_SECTION_NAMES, CARE_SECTION_ORDER } from './careItems';
import { convertRelativeDates } from './relativeDates';
import { effectiveCareStatus } from './careStatus';
import {
  AI_CHECKLIST_NOTICE_LINE,
  AI_DISCLOSURE_GUIDE_LINE,
  AI_DRAFT_NOTICE_LINES,
  AI_DRAFT_NOTICE_TITLE,
  buildAiUseDisclosure
} from '../config/aiUseNotice';

/**
 * 실험용 Write ⑧ Word 내보내기. 섹션 순서대로 본문을 쓰고, 섹션 본문 아래에 그 섹션의
 * 표·그림을 "표 n. 제목" / "그림 n. 제목"으로 넣는다. 번호는 글 전체 순서다.
 */

const FONT = '맑은 고딕';

function run(text: string, options: { bold?: boolean; size?: number; italics?: boolean; color?: string } = {}) {
  return new TextRun({ text, font: FONT, size: options.size ?? 22, bold: options.bold, italics: options.italics, color: options.color });
}

function bodyParagraphs(text: string): Paragraph[] {
  const rendered = renderClinicalAnonymizedText(text).trim();
  if (!rendered) {
    return [new Paragraph({ spacing: { after: 120 }, children: [run('(내용 없음)', { italics: true, color: '888888' })] })];
  }
  return rendered
    .split(/\n{2,}/)
    .map((block) => block.replace(/\n/g, ' ').trim())
    .filter(Boolean)
    .map((block) => new Paragraph({ spacing: { after: 160, line: 340 }, children: [run(block)] }));
}

/** "날짜 | 사건" 줄로 쓴 타임라인을 표 행으로. 그런 줄이 2개 미만이면 null (문단으로 둔다). */
export function timelineRows(text: string): string[][] | null {
  const rows = renderClinicalAnonymizedText(text)
    .split('\n')
    .map((line) => line.replace(/^[-*•\s]+/, '').trim())
    .filter((line) => line.includes('|'))
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .filter((cells) => cells.length >= 2 && cells.some(Boolean));
  if (rows.length < 2) return null;
  // CARE 타임라인 표: 날짜 | 경과 요약 | 진단 검사 | 치료 개입. 옛 초안(날짜 | 사건)도 받는다.
  const columnCount = Math.max(...rows.map((cells) => cells.length));
  const headers =
    columnCount >= 4
      ? ['날짜', '경과 요약', '진단 검사', '치료 개입']
      : columnCount === 3
        ? ['날짜', '경과 요약', '치료 개입']
        : ['날짜', '사건'];
  return [
    headers,
    ...rows.map((cells) =>
      headers.map((_, index) =>
        index < headers.length - 1 ? cells[index] || '' : cells.slice(index).join(' | ')
      )
    )
  ];
}

function tableBlock(rows: string[][]): Table {
  const columnCount = Math.max(...rows.map((row) => row.length), 1);
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(
      (row, rowIndex) =>
        new TableRow({
          tableHeader: rowIndex === 0,
          children: Array.from({ length: columnCount }, (_, index) =>
            new TableCell({
              margins: { top: 50, bottom: 50, left: 90, right: 90 },
              children: [new Paragraph({ children: [run(row[index] || '', { size: 18, bold: rowIndex === 0 })] })]
            })
          )
        })
    )
  });
}

function imageDimensions(buffer: Buffer, mimeType: string): { width: number; height: number } {
  // PNG: IHDR 폭·높이. JPEG: SOF 마커. 못 읽으면 4:3 으로 둔다.
  try {
    if (mimeType === 'image/png' && buffer.length > 24) {
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    }
    if (mimeType === 'image/jpeg') {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) break;
        const marker = buffer[offset + 1];
        const length = buffer.readUInt16BE(offset + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
        }
        offset += 2 + length;
      }
    }
  } catch {
    /* fall through */
  }
  return { width: 4, height: 3 };
}

/** 일반 Write: 문서 첫머리의 AI 초안 안내 상자. 저자가 투고 전에 지운다 (export/docxExporter.ts 의 상자와 같은 문구). */
function aiDraftNoticeBox(state: StudyWriteState, withChecklist: boolean): Table {
  const model = Object.values(state.sections || {})
    .flatMap((section) => section?.history || [])
    .map((entry) => entry?.model)
    .find(Boolean);
  const disclosure = buildAiUseDisclosure(model);
  const line = (text: string, options: { bold?: boolean; size?: number; italics?: boolean } = {}) =>
    new Paragraph({ spacing: { after: 80, line: 280 }, children: [run(text, { size: 18, ...options })] });
  const edge = { style: BorderStyle.SINGLE, size: 6, color: 'B45309' };
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { top: edge, bottom: edge, left: edge, right: edge, insideHorizontal: none, insideVertical: none },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            shading: { fill: 'FEF3C7' },
            margins: { top: 100, bottom: 100, left: 140, right: 140 },
            children: [
              line(AI_DRAFT_NOTICE_TITLE, { bold: true, size: 20 }),
              ...AI_DRAFT_NOTICE_LINES.map((text) => line(text)),
              ...(withChecklist ? [line(AI_CHECKLIST_NOTICE_LINE)] : []),
              line(AI_DISCLOSURE_GUIDE_LINE),
              line(`(국문) ${disclosure.ko}`, { italics: true }),
              line(`(영문) ${disclosure.en}`, { italics: true })
            ]
          })
        ]
      })
    ]
  });
}

const CARE_STATUS_LABELS: Record<string, string> = {
  present: '있음',
  in_record_not_in_draft: '기록에는 있으나 원고에 없음',
  not_in_record: '기록에 없음',
  not_applicable: '해당 없음',
  unchecked: '판정 없음'
};

/** 일반 Write: 투고용 CARE 체크리스트. 섹션별 점검(SW-C) 결과를 항목 표로 싣는다. 점검한 섹션이 없으면 null. */
function careChecklistRows(state: StudyWriteState): string[][] | null {
  const rows: string[][] = [['CARE 항목', '내용', '원고 위치', 'AI 판정']];
  for (const sectionId of CARE_SECTION_ORDER) {
    const items = state.sections?.[sectionId]?.careCheck?.items || [];
    for (const item of items) {
      rows.push([
        item.code,
        item.label,
        CARE_SECTION_NAMES[sectionId] || sectionId,
        CARE_STATUS_LABELS[effectiveCareStatus(item)] || String(item.status)
      ]);
    }
  }
  return rows.length > 1 ? rows : null;
}

export async function buildStudyWriteManuscriptDocx(params: {
  caseId: string;
  experimentCode?: string | null;
  state: StudyWriteState;
  attachments: AttachmentSummary[];
  /** 일반 Write 흐름: 실험용 안내 줄 대신 AI 초안 안내 상자를 싣고, 끝에 CARE 체크리스트를 붙인다 */
  generalWrite?: boolean;
}): Promise<Buffer> {
  const { caseId, state, attachments } = params;
  const checklistRows = params.generalWrite ? careChecklistRows(state) : null;
  // 첫 기록일을 넣었으면 "첫 기록일 +N일"을 실제 날짜로 내보낸다
  const dated = (text: string) => convertRelativeDates(text, state.dateAnchor).text;
  const children: Array<Paragraph | Table> = [];
  let tableNo = 0;
  let figureNo = 0;

  const titleSection = dated(state.sections?.TITLE?.draftText || '');
  const titleLine = renderClinicalAnonymizedText(titleSection).split('\n').map((line) => line.trim()).find(Boolean) || '증례보고 초안';
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 240 },
      children: [run(titleLine, { bold: true, size: 32 })]
    })
  );
  if (params.generalWrite) {
    children.unshift(aiDraftNoticeBox(state, Boolean(checklistRows)), new Paragraph({ spacing: { after: 240 }, children: [] }));
  } else {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 360 },
        children: [run('실험용 Write 로 작성한 초안 — 제출 전 저자 검토가 필요합니다', { size: 18, color: '777777' })]
      })
    );
  }

  for (const sectionId of CARE_SECTION_ORDER) {
    const section = state.sections?.[sectionId];
    if (!section) continue;
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 320, after: 120 },
        children: [run(CARE_SECTION_NAMES[sectionId] || sectionId, { bold: true, size: 26 })]
      })
    );
    // 제목 섹션은 위에 썼으므로 남은 줄(핵심 단어 등)만
    const text = sectionId === 'TITLE' ? titleSection.split('\n').slice(1).join('\n') : dated(section.draftText);
    const timeline = sectionId === 'TIMELINE' ? timelineRows(text) : null;
    if (timeline) {
      children.push(tableBlock(timeline));
      children.push(new Paragraph({ spacing: { after: 160 }, children: [] }));
    } else {
      children.push(...bodyParagraphs(text));
    }

    for (const attachmentId of section.attachmentIds) {
      const attachment = attachments.find((item) => item.id === attachmentId);
      if (!attachment) continue;
      if (attachment.kind === 'table' && attachment.tableRows && attachment.tableRows.length > 0) {
        tableNo += 1;
        children.push(
          new Paragraph({ spacing: { before: 160, after: 80 }, children: [run(`표 ${tableNo}. ${attachment.caption || attachment.fileName}`, { bold: true, size: 20 })] })
        );
        children.push(tableBlock(attachment.tableRows));
        children.push(new Paragraph({ spacing: { after: 160 }, children: [] }));
      } else if (attachment.kind === 'image') {
        const file = await getAttachmentFile(caseId, attachment.id);
        if (!file) continue;
        figureNo += 1;
        const dims = imageDimensions(file.data, file.mimeType);
        const maxWidth = 520;
        const scale = Math.min(1, maxWidth / Math.max(dims.width, 1));
        const width = Math.round(dims.width * scale) || maxWidth;
        const height = Math.round(dims.height * scale) || Math.round(maxWidth * 0.75);
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 160, after: 60 },
            children: [
              new ImageRun({
                type: file.mimeType === 'image/png' ? 'png' : 'jpg',
                data: file.data,
                transformation: { width, height }
              })
            ]
          })
        );
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 200 },
            children: [run(`그림 ${figureNo}. ${attachment.caption || attachment.fileName}`, { bold: true, size: 20 })]
          })
        );
      }
    }
  }

  if (checklistRows) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        pageBreakBefore: true,
        spacing: { before: 320, after: 120 },
        children: [run('CARE 체크리스트 (투고 전 저자 확인용)', { bold: true, size: 26 })]
      }),
      new Paragraph({ spacing: { after: 120 }, children: [run(AI_CHECKLIST_NOTICE_LINE, { size: 18, color: '777777' })] }),
      tableBlock(checklistRows)
    );
  }

  const doc = new Document({
    creator: 'CARE study write',
    sections: [{ properties: { page: { margin: { top: 1300, bottom: 1300, left: 1400, right: 1400 } } }, children }]
  });
  return Packer.toBuffer(doc);
}
