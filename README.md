# Status dos serviços — IECAS e RaizNexo

Página pública em https://status.iecas.org.

- `services.json`: lista dos serviços testados (endereço e códigos HTTP esperados).
- `.github/workflows/check.yml`: roda a cada 5 minutos, testa tudo e grava os dados na branch `data`.
- Quando um serviço falha em duas verificações seguidas, abre uma issue com o rótulo `incidente`. Quando ele volta, a issue é comentada e fechada sozinha.
- **Aviso manual** (manutenção, problema de pagamento etc.): abra uma issue com o rótulo `incidente` (e `manutencao`, se for manutenção programada). Cada comentário aparece como atualização na página. Feche a issue quando terminar.
