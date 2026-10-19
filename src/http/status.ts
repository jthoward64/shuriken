// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

/** biome-ignore-all lint/style/noMagicNumbers: Wrapper values */

import { Brand } from "effect";

// ---------------------------------------------------------------------------
// HttpStatus — branded number so status codes can't be confused with plain ints
// ---------------------------------------------------------------------------

export type HttpStatus = number & Brand.Brand<"HttpStatus">;
export const HttpStatus = Brand.nominal<HttpStatus>();

export const HTTP_OK = HttpStatus(200);
export const HTTP_CREATED = HttpStatus(201);
export const HTTP_NO_CONTENT = HttpStatus(204);
export const HTTP_MULTI_STATUS = HttpStatus(207);
export const HTTP_MOVED_PERMANENTLY = HttpStatus(301);
export const HTTP_FOUND = HttpStatus(302);
export const HTTP_SEE_OTHER = HttpStatus(303);
export const HTTP_NOT_MODIFIED = HttpStatus(304);
export const HTTP_BAD_REQUEST = HttpStatus(400);
export const HTTP_UNAUTHORIZED = HttpStatus(401);
export const HTTP_FORBIDDEN = HttpStatus(403);
export const HTTP_NOT_FOUND = HttpStatus(404);
export const HTTP_METHOD_NOT_ALLOWED = HttpStatus(405);
export const HTTP_CONFLICT = HttpStatus(409);
export const HTTP_PRECONDITION_FAILED = HttpStatus(412);
export const HTTP_REQUEST_ENTITY_TOO_LARGE = HttpStatus(413);
export const HTTP_UNSUPPORTED_MEDIA_TYPE = HttpStatus(415);
export const HTTP_INTERNAL_SERVER_ERROR = HttpStatus(500);
export const HTTP_NOT_IMPLEMENTED = HttpStatus(501);
export const HTTP_BAD_GATEWAY = HttpStatus(502);
