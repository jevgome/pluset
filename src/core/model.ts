// The normalized, zyBooks-independent shape of a captured section.
// Everything downstream (viewer, generators, AI prompts) works from these types.
//
// "html" fields hold the book's HTML as-is (unsanitized) with LaTeX delimiters
// \( \), \[ \] and $$ $$ left in place. Renderers must sanitize before display.

export interface ImageRef {
  id: string;
  /** Direct URL, or null when we don't know how to resolve this ID yet. */
  url: string | null;
  alt: string;
}

export interface Rich {
  html: string;
  images: ImageRef[];
}

interface BlockBase {
  /** zyBooks content resource ID. */
  id: number;
  caption: string;
  /** 'participation' | 'challenge' | null for reading content. */
  activityType: string | null;
}

export interface TextBlock extends BlockBase {
  kind: 'text';
  body: Rich;
}

export interface ContainerBlock extends BlockBase {
  kind: 'container';
  /** zyBooks container name: 'Figure', 'Table', 'Note', 'Example', 'Video', 'Learning outcomes', ... */
  variant: string;
  /** Number like "8.5.2" for figures, tables and examples; null for unnumbered containers. */
  label: string | null;
  /** Element ID that in-text references link to. */
  anchor: string | null;
  body: Rich;
}

export interface MultipleChoiceQuestion {
  prompt: Rich;
  choices: { label: Rich; correct: boolean; explanation: Rich }[];
}

export interface MultipleChoiceBlock extends BlockBase {
  kind: 'multipleChoice';
  questions: MultipleChoiceQuestion[];
}

export interface ShortAnswerQuestion {
  prompt: Rich;
  answers: string[];
  preferred: string | null;
  hint: string | null;
  textAfter: string | null;
  explanation: Rich;
  caseSensitive: boolean;
}

export interface ShortAnswerBlock extends BlockBase {
  kind: 'shortAnswer';
  questions: ShortAnswerQuestion[];
}

export interface AnimationBlock extends BlockBase {
  kind: 'animation';
  /** zyBooks' step-by-step text description of the animation. */
  description: string;
  /** The animation itself, as zyAnimator saved it (XML), to play it as the book does. */
  xml?: string;
  /** Its pictures' addresses, by id. */
  images?: Record<string, string>;
}

export interface DefinitionMatchBlock extends BlockBase {
  kind: 'definitionMatch';
  terms: { term: string; definition: string; explanation: string }[];
}

export interface ChallengeElement {
  id: string;
  /** 'text' | 'shortanswer' | 'dropdown' | 'image' | 'table' | other zyBooks element types. */
  type: string;
  /** Text content; may contain ${var} placeholders filled in by the level's code. */
  text: string | null;
  ariaLabel: string | null;
  placeholder: string | null;
  /** Templates like "${p_1_display}". */
  correctAnswers: string[];
  assessmentMethod: string | null;
  assessmentProperties: Record<string, unknown>;
  options: unknown[];
  /** Dropdown option order: 'sort', 'reverse-sort', or null to keep the book's order. */
  optionOrdering: string | null;
  tableData: unknown;
  image: ImageRef | null;
  /** Layout position in the zyBooks canvas, used for reading order. */
  top: number;
  left: number;
  /** Visual line this element sits on (elements on one line render side by side). */
  row: number;
}

export interface ChallengeQuestion {
  name: string;
  /** Elements shown for this question, in reading order. */
  elements: ChallengeElement[];
}

export interface ChallengeLevel {
  name: string;
  /** Python generator code for this level (runs after the shared code). */
  code: string;
  /** Solution template with ${var} placeholders. */
  explanationTemplate: string | null;
  questions: ChallengeQuestion[];
}

export interface ChallengeBlock extends BlockBase {
  kind: 'challenge';
  tool: string;
  /** Python code run before every level. */
  sharedCode: string;
  levels: ChallengeLevel[];
}

export interface UnknownBlock extends BlockBase {
  kind: 'unknown';
  resourceType: string;
  tool: string | null;
}

export type Block =
  | TextBlock
  | ContainerBlock
  | MultipleChoiceBlock
  | ShortAnswerBlock
  | AnimationBlock
  | DefinitionMatchBlock
  | ChallengeBlock
  | UnknownBlock;

/**
 * One unit of a class's content: a zyBooks section, a slide deck, a notes page, an
 * uploaded file... Every source produces these, so the viewer, practice and AI
 * features work the same whatever the source.
 */
export interface Section {
  /** The class (space) the unit belongs to. */
  space: string;
  /** ID of the source within the class that produced it. */
  source: string;
  /**
   * Short label, unique within the class: its storage key, and how it is shown to the
   * student and named to the AI (e.g. "8.5", "Lecture 3").
   */
  unit: string;
  title: string;
  /** zyBooks book code, for zyBooks units (null otherwise). */
  zyBook: string | null;
  /** zyBooks chapter and section numbers (0 for other sources). */
  chapter: number;
  section: number;
  /** zyBooks content subject, e.g. "Gerhart_FundamentalsOfFluidMechanics". */
  subject: string | null;
  blocks: Block[];
}

/** How a unit is labeled (and keyed) within its class. */
export const sectionLabel = (s: { unit: string }) => s.unit;

/** A placeholder title PowerPoint or Word fills in for an unnamed file ("PowerPoint Presentation - Slide 1"). */
export const isPlaceholderTitle = (title: string) =>
  /^(?:\s*(?:(?:microsoft\s+)?(?:powerpoint|office)\s+presentation|presentation\s*\d*|slide\s*\d+|untitled|document\s*\d*)\s*[-–—:|]?)+$/i.test(title);

/**
 * Whether a unit's title adds anything to its label (not for "Lecture 1 Pipe flow" titled
 * "Pipe flow", nor for a placeholder like "PowerPoint Presentation").
 */
export const titleAddsToLabel = (unit: string, title: string | null | undefined) =>
  !!title?.trim() && !isPlaceholderTitle(title) && !unit.toLowerCase().includes(title.toLowerCase().trim());

/** The label a zyBooks section gets by default ("8.5"). */
export const zyLabel = (chapter: number, section: number) => `${chapter}.${section}`;
