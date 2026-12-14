// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

// DAV entry points and Basic credentials per server (see ../../docker-compose.yml)

const plain = (user) => `${user}-bench-pw`;

export const SERVERS = {
	shuriken: {
		caldav: "http://127.0.0.1:18001/dav/",
		carddav: "http://127.0.0.1:18001/dav/",
		creds: (user) => [`${user}@example.com`, plain(user)],
	},
	radicale: {
		caldav: "http://127.0.0.1:18002/",
		carddav: "http://127.0.0.1:18002/",
		creds: (user) => [user, plain(user)],
	},
	baikal: {
		caldav: "http://127.0.0.1:18003/dav.php/",
		carddav: "http://127.0.0.1:18003/dav.php/",
		creds: (user) => [user, plain(user)],
	},
	sabredav: {
		caldav: "http://127.0.0.1:18004/",
		carddav: "http://127.0.0.1:18004/",
		creds: (user) => [user, plain(user)],
	},
	rustical: {
		caldav: "http://127.0.0.1:18005/caldav/",
		carddav: "http://127.0.0.1:18005/carddav/",
		// app tokens from bootstrap.sh
		creds: (user) => [user, __ENV[`RUSTICAL_${user.toUpperCase()}_TOKEN`]],
	},
};

export function server(name) {
	const s = SERVERS[name];
	if (!s) throw new Error(`unknown SERVER ${name}`);
	return s;
}
