# Gestor de Subconjunto — evolução piloto

Planejamento de uma linha de subconjuntos. Esta revisão parte do aplicativo existente e mantém os seis processos 20 BSD, 30 Clampe, 40 Preckoff, 50 Y, 60 Agulha e 70 Contagem. É um projeto independente para avaliação interna; não substitui uma FP aprovada nem sistemas oficiais.

## Organização

| Pasta | Conteúdo |
| --- | --- |
| `src/client/` | HTML, CSS, interface e regras de escala executadas no navegador |
| `public/assets/` | Imagens usadas pela interface e copiadas para `dist/` |
| `api/` | Endpoints da Vercel: `auth`, `state`, `users` e `audit` |
| `lib/` | Código compartilhado do servidor: banco, senhas, auditoria e HTTP |
| `db/` | Esquema e migrações PostgreSQL |
| `tests/` | Testes da escala, dos endpoints e de integração com PostgreSQL |
| `scripts/` | Compilação estática, utilitário de senha e servidor local com PostgreSQL |
| `media/` | Materiais originais que não são servidos pela aplicação |

`server.js` serve o resultado de `npm run build` para desenvolvimento local. `vercel.json` mantém os endpoints em `api/`, e `dist/` é gerado e ignorado pelo Git.

## Estado desta revisão

- Visão Geral mostra data/hora, FP, produto, turno, responsável, disponibilidade e cobertura por posição.
- Funcionários têm matrícula opcional, categoria, setor, presença, habilitações, restrições por posto e observações.
- FPs começam vazias. É possível criar, editar, duplicar, arquivar e excluir uma FP sem histórico; cada FP informa os postos e quantas pessoas são necessárias.
- A montagem seleciona data, turno, FP e assistentes, permite posição inicial e fixação, gera escala com avisos de falta de cobertura e aceita postos adicionais com quantidade e observação.
- Uma escala completa pode ser confirmada e consultada no Histórico. A confirmação aguarda resposta do banco SQL antes de mostrar sucesso.
- Configurações permitem gerenciar setores e turnos, além de limpar dados com confirmação digitada.
- Cada pessoa entra com a própria conta. Senhas usam hash scrypt no servidor e a sessão é um cookie HttpOnly assinado, válido por oito horas. Sair, trocar a senha, mudar o papel ou desativar a conta encerra as sessões já abertas.
- Papéis: **Administrador** (tudo, inclusive Configurações, Usuários e Auditoria), **Assistente** (funcionários, FPs e escalas; não altera setores, turnos, contas nem limpa escalas) e **Visualização** (somente leitura). As regras valem no servidor; a interface apenas esconde o que o perfil não pode usar.
- A Auditoria registra entradas, saídas, contas criadas ou alteradas e cada gravação de dados com autor, horário e resumo do que mudou (funcionários, FPs e escalas incluídos, alterados ou removidos). O Histórico mostra quem registrou cada escala.
- O limite de tentativas de login (5 por usuário e IP, 30 por IP, a cada 15 minutos) fica no banco e vale para todas as instâncias.
- Gravações feitas a partir de dados desatualizados são recusadas (409) em vez de sobrescrever o que outro dispositivo salvou.

**Esta revisão ainda não está apta a um piloto real.** Mantenha a proteção de implantação da Vercel. A interface continua em JavaScript, e o PDF é gerado pela impressão do navegador. O fluxo integrado em navegador e banco SQL precisa de validação antes de publicação.

## Desenvolvimento local

Node.js 22 ou superior:

```sh
npm ci
npm run lint
npm test
npm run build
npm start
```

Para habilitar o login local, gere o hash com `node scripts/hash-password.js`, digite a senha na entrada padrão e finalize com EOF (Ctrl+D). Defina `PILOT_ADMIN_PASSWORD_HASH` com o resultado e `AUTH_SESSION_SECRET` com pelo menos 32 caracteres aleatórios no ambiente do servidor. Não salve a senha nem o segredo no repositório. Na Vercel, configure essas variáveis como sensíveis no ambiente desejado e faça um novo deploy. Sem elas, a API responde 503. O usuário inicial é `fernando` (altere com `PILOT_ADMIN_USERNAME`).

Com banco configurado, a primeira entrada dessa conta cria o Administrador inicial na tabela `users`, com o mesmo hash. A partir daí a senha válida é a do banco: troque-a em **Minha conta** e crie as demais contas em **Usuários**. Sem banco, ou em modo de apresentação, vale apenas a conta das variáveis de ambiente.

Para rodar com um PostgreSQL local (sem Neon), use `LOCAL_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/gestor_dev node scripts/dev-pg.js --reset` (o `--reset` recria o esquema). Os testes de integração rodam quando `TEST_DATABASE_URL` aponta para um banco local descartável; ambos os scripts recusam endereços que não sejam `localhost`.

Para uma apresentação pública sem conexão ao banco, defina `PILOT_PRESENTATION_MODE=1` no ambiente de produção. Nesse modo a API de dados recusa leituras e gravações; o navegador usa apenas um rascunho local e informa essa limitação na tela. Não use o modo de apresentação para cadastrar dados que precisem aparecer em outro dispositivo.

Sem `DATABASE_URL`, o aplicativo salva somente um rascunho local. **Não confirme escalas locais como registros oficiais.** Nenhuma pessoa, FP ou escala fictícia é inserida automaticamente.

## Migração SQL, backup e restauração

1. Antes de qualquer alteração no Neon/PostgreSQL, crie um backup consistente ou um branch do banco e registre o horário e a origem. Confira contagens de `employees` e `app_settings`.
2. No banco existente, aplique `db/migrations/001_employee_role.sql` se ainda não foi aplicada; depois execute `db/migrations/002_pilot_foundation.sql` em transação. A segunda migração cria tabelas relacionais e preserva os dados anteriores. Faça uma revisão das FPs legadas com identificadores não UUID antes de habilitar o novo código.
3. Em seguida aplique `db/migrations/003_state_revision.sql` em transação, **antes** de publicar a versão que a utiliza. Ela adiciona `app_settings.revision` e a função `gestor_claim_revision`, que impede que um dispositivo com dados desatualizados sobrescreva o que outro salvou: a API responde 409 e a tela pede para recarregar. A migração é idempotente e não altera dados existentes. Depois da publicação, abas abertas na versão anterior recebem 409 no próximo salvamento e precisam ser recarregadas.
4. Aplique `db/migrations/004_users_audit.sql` em transação, também antes de publicar. Ela completa `users` (usuário, hash da senha, versão da sessão), cria `login_attempts` e prepara `audit_logs`. É idempotente e não altera dados existentes.
5. Verifique índices e chaves estrangeiras, execute leituras e escrita reversível em um banco de prévia, e só então publique a aplicação.
6. Para restaurar, interrompa gravações, restaure o backup/branch anterior e volte ao deploy compatível com aquele esquema. Não reverta apenas o código enquanto o banco recebe gravações de uma versão nova.
7. Mantenha `DATABASE_URL` apenas no servidor, configurada como segredo da Vercel. Nunca copie a string de conexão para o frontend, logs ou repositório.

`db/schema.sql` descreve a base anterior. `002_pilot_foundation.sql` amplia o esquema com `users`, `sectors`, `employee_skills`, `employee_restrictions`, `fps`, `fp_stations`, `shifts`, `schedules`, `schedule_stations`, `schedule_employees`, `schedule_organizers`, `settings` e `audit_logs`. O endpoint sincroniza os dados centrais com tabelas normalizadas, mantendo `app_settings` para compatibilidade. A conta inicial vem das variáveis de ambiente; as demais são geridas no aplicativo.

## Regras e limites

O gerador considera apenas operadores ativos e habilitados; ausentes e assistentes ficam fora dos postos. Fixações incompatíveis e seleções iniciais duplicadas geram erro. A mesma pessoa não ocupa duas posições no mesmo período. Os limites de permanência e pausas continuam presentes, e falta de equipe gera pendências em vez de uma escala inventada. Postos adicionais são atribuições manuais durante o turno. Para FP com mais de uma posição em Preckoff, a lista horária separada é ocultada; use a escala principal.

Ações de limpeza são irreversíveis no aplicativo e exigem digitação explícita. O histórico preserva nomes e posições em um snapshot, inclusive quando o cadastro de um funcionário for removido. Os registros de auditoria só são gravados pela API; o aplicativo não oferece edição nem exclusão deles.
