# Painel de Estudos

## Testar agora
Abra o `index.html` no navegador. Sem configuração, os dados ficam só nesse navegador
(eles NÃO são copiados para o Supabase depois).

## Ligar o Supabase
1. Crie um projeto em supabase.com.
2. SQL Editor: cole todo o `schema.sql` e rode.
3. Authentication > Users > Add user: crie seu e-mail e senha (marque a confirmação automática).
4. Nas configurações de Authentication, desligue "Allow new users to sign up".
5. Em `config.js`, preencha a URL do projeto e a publishable key.
   Nunca use a secret / service_role key.

## Publicar no GitHub Pages
1. Crie um repositório público e envie todos os arquivos.
2. Settings > Pages > Deploy from a branch > main / (root).

O código fica público; os dados ficam protegidos pelo login e pelas regras (RLS) do banco.

## Como o cálculo funciona
- Acerto considerado = (acertos - chutes) / total.
- Score = peso x taxa de erro da última sessão (mínimo 5%) x dias desde a última revisão.
  Tópico nunca estudado: erro 100% e 30 dias.
- Próxima revisão (começa em 7 dias de base):
  95% ou mais: dobra | 85 a 94%: x1,5 | acima de 70%: mantém | 70% ou menos: 3 dias.
- Os números ficam no início de `logic.js`.
