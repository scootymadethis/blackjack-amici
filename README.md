# Blackjack tra amici

Blackjack da giocare con gli amici, con fiches finte: nessun soldo vero, nessun account.
Chi crea la stanza manda un link, gli altri lo aprono, scrivono un nome e si siedono. Il banco lo fa il computer.

## Come si gioca

1. Apri il sito, scrivi il tuo nome e premi **Crea una stanza**.
2. Scegli le impostazioni del tavolo e premi **Apri la stanza**.
3. Premi **Copia il link invito** e mandalo agli amici (fino a 7 posti).
4. Premi **Inizia la partita**. A ogni mano ognuno sceglie le chip, punta e preme **Punta**.

## Impostazioni del tavolo

- Fiches iniziali, puntata minima e massima, massimo per le side bet, ricarica per chi resta a zero.
- Tagli delle chip al tavolo (fino a 7, anche personalizzati).
- Numero di mazzi, blackjack pagato 3 a 2 o 6 a 5, banco che sta o chiede con 17 morbido.
- Raddoppio, split, raddoppio dopo lo split, resa, assicurazione.
- Seconda carta coperta: ognuno vede solo la propria; quelle degli altri si scoprono a fine mano o se sballano.
- Side bet: Perfect Pairs, 21+3, Hot 3, Bust It.
- Tempo per la mossa e per le puntate, colore del tavolo.

Chi ha creato la stanza può cambiarle tra una mano e l'altra.

## Come funziona

Il sito è statico: non c'è un server di gioco.

- Il browser di chi crea la stanza tiene la partita: mazzo, regole e pagamenti (`js/engine.js`).
- Gli altri mandano solo le proprie mosse e ricevono lo stato del tavolo (`js/net.js`).
- I messaggi passano da un relay MQTT pubblico e gratuito. Ce ne sono tre di riserva; il link della stanza dice quale usare.
- La carta coperta del banco non lascia mai il browser dell'host finché non viene girata.

Il relay è pubblico, quindi tutto ciò che ci passa è protetto (`js/secure.js`):

- Il link invito contiene, dopo il `#`, la chiave pubblica dell'host. Quella parte del link non viene mai inviata a nessun server: chi non ha il link non può leggere né scrivere nulla nella stanza.
- Lo stato del tavolo è cifrato e firmato dall'host: nemmeno un invitato può falsificarlo.
- Ogni browser crea una propria coppia di chiavi. Le mosse di un giocatore e la sua vista personale (le carte coperte) sono cifrate solo tra lui e l'host, quindi gli altri non possono leggerle né muovere al suo posto.

Limiti da sapere:

- Se l'host ricarica la pagina la partita riprende; se la chiude, la stanza si ferma finché non torna.
- Il relay è un servizio gratuito di terzi: può capitare che sia lento o irraggiungibile.
- L'host è l'arbitro: il suo browser conosce il mazzo e tutte le carte. È un gioco tra amici, non usarlo per giocare soldi.
- Chi ha il link invito può entrare: mandalo solo a chi vuoi al tavolo.

## Sviluppo

```
npm test      # test del motore di gioco
npm start     # sito in locale su http://localhost:5173
```

Per provare più giocatori nello stesso browser, apri il link della stanza aggiungendo `?u=2`, `?u=3`… prima del `#`.
