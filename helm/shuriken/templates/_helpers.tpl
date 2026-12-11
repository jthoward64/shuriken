{{- /*
SPDX-FileCopyrightText: 2026 Tag Howard <tag@jthoward.dev>
SPDX-License-Identifier: AGPL-3.0-or-later
*/ -}}
{{/*
Expand the name of the chart.
*/}}
{{- define "shuriken.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Fully qualified app name, capped at 63 chars to fit Kubernetes name limits.
*/}}
{{- define "shuriken.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "shuriken.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "shuriken.labels" -}}
helm.sh/chart: {{ include "shuriken.chart" . }}
{{ include "shuriken.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- with .Values.commonLabels }}
{{ toYaml . }}
{{- end }}
{{- end -}}

{{- define "shuriken.selectorLabels" -}}
app.kubernetes.io/name: {{ include "shuriken.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "shuriken.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "shuriken.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{/*
Name of the chart-managed Secret holding sensitive config that hasn't been
redirected to a per-field existingSecret (see shuriken.secretEnvVar below).
*/}}
{{- define "shuriken.secretName" -}}
{{- printf "%s-secret" (include "shuriken.fullname" .) -}}
{{- end -}}

{{/*
Renders one `env:` entry sourcing a sensitive value from a Secret via
secretKeyRef — either a per-field `existingSecret` override, or (falling
back) the chart-managed Secret under the given key. Renders nothing when
neither a plaintext value nor an existingSecret override is set, so the app
sees the env var as absent (same as leaving the config value unset). Call as:
  {{- include "shuriken.secretEnvVar" (dict "root" $ "name" "DATABASE_URL" "value" .Values.config.database.url "existingSecret" .Values.config.database.existingSecret) }}
*/}}
{{- define "shuriken.secretEnvVar" -}}
{{- if .existingSecret.name }}
- name: {{ .name }}
  valueFrom:
    secretKeyRef:
      name: {{ .existingSecret.name }}
      key: {{ .existingSecret.key }}
{{- else if .value }}
- name: {{ .name }}
  valueFrom:
    secretKeyRef:
      name: {{ include "shuriken.secretName" .root }}
      key: {{ .name }}
{{- end }}
{{- end -}}

{{/*
Image reference (repository:tag). Falls back to .Chart.AppVersion when no
tag is given so Renovate/Dependabot only have one source of truth.
*/}}
{{- define "shuriken.image" -}}
{{- $tag := default .Chart.AppVersion .Values.image.tag -}}
{{- printf "%s:%s" .Values.image.repository $tag -}}
{{- end -}}

{{/*
V8 old-space limit in MiB: v8MaxOldSpaceMiB when set, else half of
resources.limits.memory, else empty (V8 keeps its default, sized from the
node's memory rather than the container's limit).
*/}}
{{- define "shuriken.v8MaxOldSpaceMiB" -}}
{{- if ne (toString .Values.v8MaxOldSpaceMiB) "" -}}
{{- .Values.v8MaxOldSpaceMiB -}}
{{- else -}}
{{- $mem := toString (dig "limits" "memory" "" (.Values.resources | default dict)) -}}
{{- $units := dict "Ki" 1024 "Mi" 1048576 "Gi" 1073741824 "Ti" 1099511627776 "k" 1000 "M" 1000000 "G" 1000000000 "T" 1000000000000 -}}
{{- $bytes := 0.0 -}}
{{- range $suffix, $factor := $units -}}
{{- if hasSuffix $suffix $mem -}}
{{- $bytes = mulf (trimSuffix $suffix $mem | float64) $factor -}}
{{- end -}}
{{- end -}}
{{- if and (eq $bytes 0.0) (regexMatch "^[0-9]+$" $mem) -}}
{{- $bytes = float64 $mem -}}
{{- end -}}
{{- if gt $bytes 0.0 -}}
{{- divf $bytes 2097152 | floor | int -}}
{{- end -}}
{{- end -}}
{{- end -}}
