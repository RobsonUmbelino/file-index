# FileIndex

Catálogo desktop para indexar e pesquisar arquivos de pastas, discos e outras unidades. A aplicação funciona localmente, inclusive sem conexão à internet. Os arquivos são lidos para a coleta de metadados e o cálculo de SHA-256.

## Instalação e execução

Pré-requisitos para desenvolvimento no Windows x64:

- Node.js 24 LTS ou Node.js 22.12+ com npm
- Internet para baixar as dependências e ferramentas de empacotamento na primeira execução

```powershell
npm ci
npm run dev
```

O comando de desenvolvimento compila o código e abre a janela desktop. Execute-o novamente após editar o código. A interface é carregada de arquivos locais. Para abrir uma compilação existente, use `npm start`.

1. Em **Diretórios**, selecione as pastas ou raízes de unidades que deseja cadastrar.
2. Use **Indexar todos** ou o botão de indexação de um diretório para atualizar o catálogo.
3. Use **Recalcular hashes** para forçar a leitura de todo o conteúdo no escopo escolhido.
4. Consulte os registros em **Arquivos** e veja os resultados e os erros de cada varredura em **Histórico**.

### Pausar e continuar

Durante a indexação, clique em **Pausar** e espere aparecer **Indexação pausada**. Nesse ponto o progresso já foi salvo no perfil atual, e você pode fechar o FileIndex ou desligar o computador. Ao reabrir o aplicativo, clique em **Continuar** no painel de indexação. Se um diretório já levantado estiver inacessível, reconecte a unidade e tente continuar novamente.

Uma indexação pausada ocupa a fila até ser retomada ou cancelada. Os arquivos já gravados na sessão são preservados, inclusive na modalidade completa. Os hashes interrompidos recomeçam a leitura do arquivo, e um levantamento interrompido reinicia apenas o diretório que estava sendo examinado. A verificação de arquivos ausentes ocorre somente quando a etapa correspondente termina com sucesso.

O banco é criado na primeira execução em `app.getPath('userData')/fileindex.sqlite3`. O caminho efetivo aparece em **Configurações**.

### Localizar arquivos duplicados

Abra **Duplicados** para consultar todo o catálogo. O agrupamento usa o par tamanho em bytes e SHA-256 já armazenado. Nomes, extensões e datas podem ser diferentes, inclusive para cópias na mesma pasta. Expanda um grupo para conferir os caminhos completos e use **Detalhes e ações** para abrir o arquivo ou sua pasta e copiar o caminho ou o hash.

Os filtros escolhem grupos e mantêm suas cópias visíveis. Por exemplo, ao filtrar pela unidade `D:`, um grupo com cópias em `C:` e `D:` continua exibindo ambas. As opções de mesma pasta ou unidade pedem pelo menos duas cópias naquele local. A busca inclui arquivos vazios e origens com falhas registradas de acesso. Arquivos confirmados como ausentes ficam fora da visualização inicial, e hashes inválidos ou identificados como desatualizados ficam fora dos grupos.

A disponibilidade reflete o último resultado conhecido da indexação. A tela distingue falhas de acesso à origem, ausências confirmadas e erros de arquivo sem consultar os discos. No Windows, a unidade é identificada pela letra ou pelo compartilhamento UNC registrado no caminho. Em sistemas POSIX, o catálogo atual exibe `/` pois os registros anteriores guardam o caminho, sem a identidade do ponto de montagem.

O espaço recuperável é o tamanho lógico de todas as cópias excedentes. Hard links, compactação e outras características do armazenamento podem produzir um valor físico diferente. A consulta é somente leitura e usa os lotes já gravados quando executada durante uma indexação. A tela atualiza os resultados no fim da indexação e conserva os filtros selecionados.

### Perfis e atualização

O FileIndex usa `app.isPackaged` para selecionar o perfil antes de abrir o banco, a sessão do Chromium e a trava de instância única. No Windows, a versão instalada mantém o caminho anterior em `%APPDATA%\FileIndex`. O desenvolvimento usa `%APPDATA%\FileIndex Dev`, com banco, configurações, arquivos da sessão e logs próprios. É possível abrir uma instância de cada versão ao mesmo tempo. Cada perfil mantém sua própria trava.

O instalador mantém a identidade `local.fileindex.desktop`. Ao abrir a versão atualizada, o app salva uma cópia consistente do banco em `backups/v<versão>-*/fileindex.sqlite3` dentro do perfil antes de aplicar migrações. A API de backup SQLite inclui transações já confirmadas que ainda estejam no WAL. Se o backup falhar, a migração não começa. A migração v3 adiciona índices de consulta e sinaliza hashes que o histórico já havia identificado como desatualizados. Ela preserva os diretórios, metadados, hashes, histórico e configurações existentes.

## Testes e build

```powershell
npm test
npm run build
npm run pack:win
npm run dist:win
npm run test:packaged
```

`npm test` usa o Electron como runtime Node para exercitar o binário nativo do SQLite e o worker real. `npm run pack:win` gera o executável desempacotado em `release/win-unpacked`. `npm run dist:win` gera o instalador NSIS x64 em `release`. A distribuição local é configurada sem assinatura Authenticode.

O Electron Builder prepara o `better-sqlite3` no pós-instalação e durante o empacotamento, com a versão e arquitetura do Electron. O arquivo nativo `.node` fica descompactado de ASAR. Se houver incompatibilidade após trocar a versão do Electron, execute `npx electron-builder install-app-deps`. A compilação local do módulo, quando não há binário pré-compilado para a plataforma, requer Python e as ferramentas C++ do Visual Studio no Windows.

`npm run test:packaged` usa perfis temporários para verificar a execução simultânea dos ambientes, acompanhar a leitura de um arquivo de 2 GiB e conferir a tela de duplicados. Os testes automatizados também verificam a migração de bancos legados, consultas durante uma indexação e os planos das consultas de duplicados com `EXPLAIN QUERY PLAN`.

## Arquitetura

| Pasta | Responsabilidade |
| --- | --- |
| `src/main` | Janela Electron, isolamento dos perfis, diálogo nativo e IPC validado |
| `src/main/database` | Migrações, catálogo, consultas paginadas e persistência da indexação |
| `src/main/filesystem` | Validação de raízes e enumeração recursiva sem links simbólicos ou junctions |
| `src/main/indexing` | Coordenação e cancelamento, worker, processamento em lote e SHA-256 em streams |
| `src/preload` | API tipada e restrita exposta via context bridge |
| `src/renderer` | Interface React com Vite, Tailwind CSS e componentes shadcn/ui |
| `src/shared` | Contratos compartilhados para IPC, catálogo e histórico |

O renderer roda isolado, com sandbox e sem acesso ao Node. A janela carrega os recursos locais com CSP. O processo principal mantém uma conexão SQLite para o catálogo e o worker mantém outra para a indexação. O WAL permite consultas concorrentes enquanto o worker grava em lotes de até 128 arquivos ou ao publicar o próximo progresso. O banco, seus arquivos auxiliares e os backups dos dois perfis ficam fora das varreduras.

As consultas de duplicados usam um worker com conexão SQLite somente leitura. O índice parcial `files_duplicate_key` agrupa as chaves válidas e permite localizar os membros por tamanho e hash. O SQLite pagina os grupos, carrega os arquivos do grupo selecionado sob demanda e calcula os indicadores sem uma tabela persistente de duplicidades.

### Etapas e progresso

1. **Levantamento** lê metadados, conta arquivos, tamanhos e diretórios e registra erros. O worker guarda o inventário no SQLite para que a fila possa sobreviver a uma pausa. O progresso é indeterminado nessa etapa.
2. **Indexação** usa o inventário paginado e reconfirma cada arquivo antes de processá-lo. Os chunks do SHA-256 alimentam os contadores de leitura e as barras individuais. O worker publica o progresso a cada 350 ms, e os indicadores do catálogo e do histórico consultam dados gravados em intervalos de até 500 ms.

O **tamanho encontrado** é a soma dos metadados do levantamento. O **tamanho indexado** soma os arquivos gravados com sucesso, inclusive os que reutilizaram o hash. O **volume processado** usa o tamanho previsto como crédito por tentativa e inclui a leitura parcial das tentativas em andamento. Os **bytes lidos** contam apenas os chunks entregues ao cálculo de hash, inclusive leituras parciais. A velocidade usa média móvel. A estimativa de tempo combina o trabalho de leitura restante e o custo observado das operações que reutilizam hashes, quando há amostras suficientes.

Arquivos criados depois do levantamento são considerados na próxima execução. O worker reconfirma caminhos do catálogo que ficaram de fora do inventário antes de marcá-los como ausentes. Em discos mecânicos, vale usar uma concorrência menor em **Configurações** para reduzir a disputa entre leituras.

### Banco e regras de indexação

- `indexed_directories` persiste as raízes. `indexed_files` guarda um registro por caminho normalizado, com índices por nome, extensão, tamanho, data, hash e tamanho + hash. Arquivos com o mesmo conteúdo podem compartilhar o mesmo hash.
- `directory_files` vincula cada caminho às raízes que o contêm e registra a última varredura que o encontrou em cada uma. Ao remover uma raiz, os arquivos exclusivos dela saem do catálogo e o histórico das execuções permanece.
- `scan_sessions` armazena uma execução por raiz, inclusive quando várias raízes são indexadas juntas. `scan_errors` preserva os erros por caminho. `settings` armazena tema e concorrência.
- A varredura incremental compara tamanho e modificação para reusar o SHA-256. O cálculo confere a identidade e os metadados antes e depois da leitura. Hashes e datas anteriores são preservados para arquivos ausentes.
- A reconciliação de ausências ocorre por raiz, em uma transação ao fim de uma execução bem-sucedida. Qualquer falha de leitura naquela raiz ou cancelamento preserva os vínculos que não foram observados. Um arquivo com mais de um vínculo é considerado ausente no catálogo quando nenhum deles está presente.
- O dashboard soma os registros disponíveis e com erro uma única vez, excluindo ausências. Os indicadores de progresso por arquivos e volume atingem 100% quando o inventário foi tratado, inclusive se houver falhas individuais.
- As migrações são ordenadas em `schema.ts` e versionadas com `PRAGMA user_version`. Os índices de tamanho e SHA-256 aceitam hashes compartilhados por caminhos distintos.
