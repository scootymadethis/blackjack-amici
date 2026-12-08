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

Limiti da sapere:

- Se l'host ricarica la pagina la partita riprende; se la chiude, la stanza si ferma finché non torna.
- Il relay è un servizio gratuito di terzi: può capitare che sia lento o irraggiungibile.
- È un gioco tra amici: un amico esperto potrebbe curiosare nei messaggi del relay. Non usarlo per giocare soldi.

## Sviluppo

```
npm test      # test del motore di gioco
npm start     # sito in locale su http://localhost:5173
```

Per provare più giocatori nello stesso browser, apri il link della stanza aggiungendo `?u=2`, `?u=3`… prima del `#`.
