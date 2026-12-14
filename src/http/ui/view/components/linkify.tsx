// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { Fragment, type VNode } from "preact";

export type LinkSegment =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "url"; readonly text: string; readonly href: string }
	| { readonly kind: "email"; readonly text: string; readonly href: string };

// An http(s) URL, or an email address with an optional mailto: prefix
const LINK_PATTERN =
	/(https?:\/\/[^\s<>"']+)|(?:mailto:)?([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/giu;

const TRAILING_PUNCTUATION = ".,;:!?'\"";

const count = (s: string, ch: string): number => s.split(ch).length - 1;

// Drops sentence punctuation after a URL, and a closing paren the URL did not open
const trimUrl = (url: string): string => {
	let end = url.length;
	while (end > 0) {
		const last = url.charAt(end - 1);
		const body = url.slice(0, end);
		const strayParen = last === ")" && count(body, ")") > count(body, "(");
		if (!(TRAILING_PUNCTUATION.includes(last) || strayParen)) {
			break;
		}
		end -= 1;
	}
	return url.slice(0, end);
};

/** Splits plain text into text, URL and email segments */
export const linkSegments = (text: string): ReadonlyArray<LinkSegment> => {
	const out: Array<LinkSegment> = [];
	let cursor = 0;
	const pushText = (to: number) => {
		if (to > cursor) {
			out.push({ kind: "text", text: text.slice(cursor, to) });
		}
	};
	for (const m of text.matchAll(LINK_PATTERN)) {
		const [whole, url, email] = m;
		const at = m.index;
		if (url !== undefined) {
			const trimmed = trimUrl(url);
			pushText(at);
			out.push({ kind: "url", text: trimmed, href: trimmed });
			cursor = at + trimmed.length;
		} else if (email !== undefined) {
			pushText(at);
			out.push({ kind: "email", text: whole, href: `mailto:${email}` });
			cursor = at + whole.length;
		}
	}
	pushText(text.length);
	return out;
};

/** Plain text with its URLs and email addresses as links; text is escaped by Preact, never parsed as HTML */
export const Linkified = ({ text }: { readonly text: string }): VNode => {
	// Segments are keyed by where they start in the text
	const keyed: Array<{ readonly seg: LinkSegment; readonly at: number }> = [];
	let offset = 0;
	for (const seg of linkSegments(text)) {
		keyed.push({ seg, at: offset });
		offset += seg.text.length;
	}
	return (
		<>
			{keyed.map(({ seg, at }) =>
				seg.kind === "text" ? (
					<Fragment key={at}>{seg.text}</Fragment>
				) : (
					<a
						key={at}
						href={seg.href}
						class="link break-words"
						target={seg.kind === "url" ? "_blank" : undefined}
						rel={seg.kind === "url" ? "noopener noreferrer" : undefined}
					>
						{seg.text}
					</a>
				),
			)}
		</>
	);
};
