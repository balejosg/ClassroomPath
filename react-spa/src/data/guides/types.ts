import type { PublicGuideSlug } from '@classroompath/contracts';

export interface GuideLinkSegment {
  readonly label: string;
  readonly href: string;
  readonly external?: boolean;
}

export type GuideTextSegment = string | GuideLinkSegment;

export type GuideInlineContent = readonly GuideTextSegment[];

export interface GuideListItem {
  readonly strong?: GuideInlineContent;
  readonly content: GuideInlineContent;
}

export type GuideBlock =
  | { readonly type: 'paragraph'; readonly content: GuideInlineContent }
  | { readonly type: 'list'; readonly items: readonly GuideListItem[] }
  | {
      readonly type: 'table';
      readonly headers: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly type: 'subheading'; readonly text: string };

export interface GuideSection {
  readonly heading: string;
  readonly blocks: readonly GuideBlock[];
}

export interface GuideFaq {
  readonly q: string;
  readonly a: string;
}

export interface GuideCta {
  readonly text: GuideInlineContent;
  readonly primaryLabel: string;
  readonly primaryHref: string;
  readonly secondaryLabel: string;
  readonly secondaryHref: string;
  readonly secondaryExternal?: boolean;
}

export interface GuideArticle {
  readonly slug: PublicGuideSlug;
  readonly title: string;
  readonly description: string;
  readonly h1: string;
  readonly categoryLabel: string;
  readonly readingMinutes: number;
  readonly publishedAt: '2027-01-02';
  readonly modifiedAt: '2027-01-02';
  readonly directAnswer: string;
  readonly intro: readonly string[];
  readonly sections: readonly GuideSection[];
  readonly faqs: readonly GuideFaq[];
  readonly relatedSlugs: readonly PublicGuideSlug[];
  readonly cta: GuideCta;
}
