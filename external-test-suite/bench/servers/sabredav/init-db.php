<?php
// SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
// SPDX-License-Identifier: AGPL-3.0-or-later

$pdo = new PDO('sqlite:data/db.sqlite');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
foreach (glob($argv[1] . '/sqlite.*.sql') as $file) {
    $pdo->exec(file_get_contents($file));
}
$pdo->exec("DELETE FROM users; DELETE FROM principals;");
$user = $pdo->prepare('INSERT INTO users (username, digesta1) VALUES (?, ?)');
$principal = $pdo->prepare('INSERT INTO principals (uri, email, displayname) VALUES (?, ?, ?)');
foreach (['alice' => 'Alice', 'bob' => 'Bob'] as $name => $display) {
    $user->execute([$name, password_hash("$name-bench-pw", PASSWORD_DEFAULT)]);
    $principal->execute(["principals/$name", "$name@example.com", $display]);
    $principal->execute(["principals/$name/calendar-proxy-read", null, null]);
    $principal->execute(["principals/$name/calendar-proxy-write", null, null]);
}
