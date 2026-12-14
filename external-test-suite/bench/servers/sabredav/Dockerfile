# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

FROM composer:2@sha256:faffbcaa22e8687143d4d26d474105f78a9ab13cd2835e3292b52d2768d75e50 AS build
WORKDIR /app
RUN composer require --no-interaction --optimize-autoloader sabre/dav:4.7.1
# examples/ (and its SQL schemas) is export-ignored from both the Composer
# package and GitHub's tag archives; f36f002 is tag 4.7.1
ADD https://github.com/sabre-io/dav.git#f36f002dce082e1d425c4a0dc8c71a6b176c3b07 /tmp/dav
RUN mkdir sql && cp /tmp/dav/examples/sql/sqlite.*.sql sql/

FROM php:8.4-apache@sha256:95c1a1dfaaffef4bcfee563838c50620457a3c00196c4bf5ddb66934d707fea2
RUN docker-php-ext-install opcache \
    && cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini" \
    && a2enmod rewrite \
    && printf '<Directory /var/www/html>\n  RewriteEngine On\n  RewriteCond %%{REQUEST_URI} !^/server\\.php\n  RewriteRule ^ server.php [L]\n</Directory>\n' > /etc/apache2/conf-enabled/sabredav.conf
WORKDIR /var/www/html
COPY --from=build /app/vendor ./vendor
COPY --from=build /app/sql /tmp/sql
COPY server.php init-db.php ./
RUN mkdir data && php init-db.php /tmp/sql && rm init-db.php && chown -R www-data:www-data data
