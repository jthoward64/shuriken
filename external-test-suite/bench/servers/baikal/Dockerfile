# SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
# SPDX-License-Identifier: AGPL-3.0-or-later

FROM composer:2@sha256:faffbcaa22e8687143d4d26d474105f78a9ab13cd2835e3292b52d2768d75e50 AS src
ADD --checksum=sha256:c24875733394dcf4f2f95bb18dac0e9eacc4392082e1960f08122c18304ccd56 \
    https://github.com/sabre-io/Baikal/releases/download/0.13.1/baikal-0.13.1.zip /tmp/baikal.zip
RUN unzip -q /tmp/baikal.zip -d /src

FROM mariadb:11.8@sha256:f9c8e1499321d4fef75cd16828bfa6e64a108710ab50c27a27e27812f22afc24 AS db
COPY --from=src /src/baikal/Core/Resources/Db/MySQL/db.sql /docker-entrypoint-initdb.d/01-schema.sql
COPY users.sql /docker-entrypoint-initdb.d/02-users.sql

FROM php:8.4-apache@sha256:95c1a1dfaaffef4bcfee563838c50620457a3c00196c4bf5ddb66934d707fea2 AS app
RUN docker-php-ext-install pdo_mysql opcache \
    && cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini" \
    && a2enmod rewrite \
    && sed -ri 's#/var/www/html#/var/www/baikal/html#g' /etc/apache2/sites-available/000-default.conf \
    && printf '<Directory /var/www/baikal/html>\n  AllowOverride All\n</Directory>\n' > /etc/apache2/conf-enabled/baikal.conf
COPY --from=src --chown=www-data:www-data /src/baikal /var/www/baikal
COPY --chown=www-data:www-data baikal.yaml /var/www/baikal/config/baikal.yaml
