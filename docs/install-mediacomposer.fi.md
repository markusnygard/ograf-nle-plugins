<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# OGrafin asennus Media Composeriin (Windows) (odottaa Avidin hyväksyntää)

Pääkäyttäjille, jotka ottavat OGraf-grafiikat käyttöön Media Composer -työasemalla tai kannettavalla. Ohje kattaa kaiken latauksesta ensimmäiseen grafiikkaan aikajanalla. Asennusohjelmaa (1.3.0) ei ole koodiallekirjoitettu, ja se on kahtena versiona (osio 1). English version: [install-mediacomposer.md](install-mediacomposer.md).

**Opetusvideot (YouTube):** [OGraf Media Composerissa](https://youtu.be/c9JgTVN8DS8) · [OGraf Renderer ja SPX Packit](https://youtu.be/YokLnq-AzaQ)

Yksi asennusohjelma asentaa molemmat osat:

| Osa | Mitä tekee | Minne asennetaan |
|---|---|---|
| OGraf-renderer | Editori-ikkuna, renderöi grafiikat kuvatiedostoiksi | `C:\Program Files\OGraf NLE\Renderer` |
| Media Composer -efekti | *OGraf Graphic* -efekti Effect Palettessa | `C:\Program Files\Avid\AVX2_Plug-Ins\OGrafNLE.avx` |

Asennus vaatii järjestelmänvalvojan oikeudet. Toimittajat käyttävät kaikkea ilman niitä. Lisätietoja (englanniksi): [user-rights.md](user-rights.md).

## 1. Ennen kuin aloitat

Tarvitset:

1. Windows 10 tai 11, 64-bittinen.
2. Media Composer 25.12 tai uudempi.
3. Asennusohjelma: lataa uusin GitHubin [ograf-nle-yle-repositorion Releases-sivulta](https://github.com/markusnygard/ograf-nle-yle/releases) (repositorio on yksityinen, kunnes Avid hyväksyy efektin jakamisen: pyydä pääsy Yleltä). Jokaisessa julkaisussa on tiedoston SHA-256-tarkistussumma. Versioita on kaksi; ne toimivat samalla tavalla:
    - **Yle:** `OGrafNLE-MediaComposer-Yle-Setup-1.3.0.exe` (julkaisut `mc-v…`), vain Ylelle.
    - **Kumppanit:** `OGrafNLE-MediaComposer-Partner-Setup-1.3.0.exe` (julkaisut `mc-partner-v…`), Ylen ulkopuolisille organisaatioille. Sen renderer käyttää vain rojaltivapaita mediakoodekkeja: grafiikoissa, jotka toistavat videota, kannattaa käyttää WebM-muotoa (VP8/VP9/AV1); MP4 (H.264) -video toistuu vain, jos koneen näytönohjain purkaa sen. Renderöinti on muuten sama.
4. Järjestelmänvalvojan oikeudet koneelle.
5. Jos kone käyttää NEXISiä: OGraf-työtilojen polut, esimerkiksi `\\nexis\OGrafJobs` (renderöidyt grafiikat) ja `\\nexis\OGrafLibrary` (grafiikkakirjasto). Käytä samoja työtiloja kaikilla työasemilla, jotta sekvenssit aukeavat kaikkialla.

Node.js:ää ei tarvita.

## 2. Asennus

1. **Sulje Media Composer.** Asennusohjelma tarkistaa tämän ja odottaa, kunnes se on suljettu.
2. Käynnistä asennusohjelma.
    - Windows kysyy, sallitaanko **tuntemattoman julkaisijan** sovellus (asennusohjelmaa ei ole allekirjoitettu): napsauta **Kyllä**.
    - Jos tiedosto on ladattu verkosta, Windows SmartScreen voi estää sen ensin: napsauta **Lisätietoja → Suorita silti**.
3. Valitse kieli (suomi tai englanti).
4. Hyväksy asennuskansio (`C:\Program Files\OGraf NLE`).
5. **Jaettu tallennustila (NEXIS)** -sivulla:
    - **Renderöidyt grafiikat (työt):** NEXIS-kansio renderöidyille grafiikoille, esimerkiksi `\\nexis\OGrafJobs`.
    - **Grafiikkakirjasto:** NEXIS-kansio, jossa OGraf-grafiikat ovat, esimerkiksi `\\nexis\OGrafLibrary`.
    - Kirjoita polut tai käytä **Selaa**-painiketta. **Jätä molemmat tyhjiksi koneella, jossa ei ole NEXISiä.**
    - Jos kansioon ei juuri nyt saada yhteyttä (kannettava pois verkosta), asennusohjelma kysyy *Käytetäänkö sitä silti?*: vastaa **Kyllä**, jos polku on oikein.

    ![Asennusohjelman Jaettu tallennustila (NEXIS) -sivu, jossa molemmat NEXIS-kansiot on täytetty](images/mc-installer-nexis.fi.png)

    - **Ilman NEXISiä** seuraava sivu, **Renderöidyt grafiikat tällä koneella**, kysyy kansiota tältä koneelta (oletus `C:\OGraf\Jobs`). Kaikki koneen käyttäjät tallentavat sinne. Aiemmin käyttäjän `Documents\OGraf\Jobs`-kansioon tehdyt grafiikat toimivat edelleen. NEXISin kanssa sivu ohitetaan.

    ![Asennusohjelman Renderöidyt grafiikat tällä koneella -sivu, oletuskansio C:\OGraf\Jobs](images/mc-installer-local.fi.png)

6. Napsauta **Asenna** ja sitten **Valmis**.

Asennusohjelma lisää myös Käynnistä-valikkoon kohdan **OGraf Renderer**. Toimittajien ei tarvitse käynnistää sitä: efekti käynnistää rendererin tarvittaessa.

## 3. NEXIS, kannettavat ja katkot

Kaikki koneet toimivat samalla tavalla; mitään ei tarvitse valita:

| Tilanne | Mitä tapahtuu |
|---|---|
| NEXIS-polkuja ei annettu | Renderöidyt grafiikat menevät asennusohjelmassa valittuun kansioon (oletus `C:\OGraf\Jobs`); kirjasto on käyttäjän `Documents\OGraf\Library`. |
| NEXISiin saadaan yhteys | Uudet grafiikat tallennetaan NEXISiin. |
| NEXISiin ei saada yhteyttä (kannettava pois verkosta, katko) | Uudet grafiikat tallennetaan koneelle (`Documents\OGraf\Jobs`). OGraf-editori näyttää keltaisen merkinnän *Saved on this computer*. |
| NEXIS palaa | Renderer kysyy: *"N graphics were saved on this computer… Move them to NEXIS?"* Valitse **Move now**, tai myöhemmin ilmoitusalueen kuvakkeesta: *Move N graphics to nexis…*. Niitä käyttävät sekvenssit toimivat edelleen. |
| Grafiikkakirjasto ilman verkkoa | Renderer pitää NEXISin grafiikkakirjastosta kopion koneella ja päivittää sen 5 minuutin välein, kun NEXISiin saadaan yhteys. Ilman NEXISiä käytetään kopiota, joten toimittajat voivat silti tehdä grafiikoita ja trimmata niitä. |

NEXIS tarkistetaan 30 sekunnin välein ja aina, kun uusi grafiikka luodaan. Ilmoitusalueen kuvakkeen valikko näyttää, minne uudet grafiikat juuri nyt menevät (*New graphics: nexis* tai *this computer*).

NEXISiin tallennettuja grafiikoita ei voi näyttää, kun kone on ilman verkkoyhteyttä.

## 4. Toimivuuden tarkistus

1. Käynnistä Media Composer. Effect Paletessa on kategoria **OGraf** ja siinä efekti **OGraf Graphic**.
2. Avaa sekvenssi, jonka V1:llä on kuvaa, tuetussa formaatissa: 1080i50, 1080p25/50, 2160p25/50, pysty 1080×1920 tai neliö 1080×1080 (25 tai 50 fps).
3. Lisää videoraita V2. Varmista, että raidan monitorikuvake (silmä) on **V2:lla**.
4. Vedä **OGraf Graphic** V2:n tyhjään kohtaan (filler) kuvan yläpuolelle.
5. Valitse se ja avaa Effect Editor. Napsauta **OGraf Editor**. Renderer käynnistyy (ensimmäisellä kerralla muutama sekunti), ja OGraf-editori aukeaa. Sen ollessa auki Media Composerin yläreunassa on kapea *Editing in OGraf* -palkki: napsauta sitä tuodaksesi editorin eteen, tai napsauta sen ×-merkkiä lopettaaksesi odottamisen.

    ![Editing in OGraf -palkki: Editing in OGraf — Save & Render there, Show editor ja sulkupainike](images/mc-editing-bar.png)

6. Valitse grafiikka, täytä tekstit ja paina **Save & Render**. Editori sulkeutuu heti, ja grafiikka renderöityy taustalla, joten voit jatkaa seuraavaan grafiikkaan. Oikean alakulman pieni *OGraf rendering* -ikkuna näyttää jokaiselle grafiikalle palkin, jossa on grafiikan teksti: palkki täyttyy oranssista keltaisen kautta vihreään ja muuttuu kokonaan vihreäksi, kun grafiikka on renderöity. Myös trimmauksen jälkeiset uudelleenrenderöinnit näkyvät siinä. Ikkunaa voi siirtää vetämällä otsikosta; sen × piilottaa sen seuraavaan renderöintiin asti. Kun grafiikka on renderöity, se näkyy V1:n päällä seuraavalla kerralla, kun Media Composer piirtää ruudun (siirrä toistopäätä).

    ![OGraf rendering -ikkuna: yksi grafiikka valmis (vihreä), yksi 80 %:ssa (oranssista keltaiseen), yksi odottaa](images/ograf-rendering-window.png)

7. Toista sekvenssi. Jos toistosta putoaa ruutuja, renderöi efektit: merkitse In/Out grafiikoiden yli ja valitse **Render In/Out** (tai valitse efektit ja renderöi ne). Sen jälkeen grafiikat toistuvat sulavasti. Renderöinti odottaa taustalla vielä renderöityviä grafiikoita, joten kun efektin pallukka on poissa, valmis grafiikka on mukana.

*[Kuva: Effect Palette, jossa OGraf-kategoria ja OGraf Graphic -efekti]*

**Lisää grafiikkakansioita:** toimittaja voi lisätä omia kansioitaan: ilmoitusalueen kuvake → *Graphics libraries → Add library folder…*, tai editorin grafiikkavalitsimessa *Add library folder…*.

## 5. Päivittäminen

1. Sulje Media Composer.
2. Käynnistä uusi asennusohjelma. NEXIS-sivulla näkyvät edellisellä kerralla annetut polut; muuta niitä tarvittaessa.

Aikajanoilla jo olevat grafiikat toimivat edelleen. Toisen version asentaminen toisen päälle korvaa sen.

## 6. Poistaminen

1. Sulje Media Composer.
2. *Asetukset → Sovellukset → Asennetut sovellukset* → **OGraf NLE for Media Composer** → **Poista asennus**.

Tämä poistaa rendererin, efektin ja koneen asetukset. Käyttäjille kuuluva jää:

- käyttäjien asetukset ja lokit: `%APPDATA%\ograf-nle`;
- koneelle tallennetut grafiikat: `Documents\OGraf`;
- kirjastokopiot: `%LOCALAPPDATA%\ograf-nle\library-copies` (voi poistaa turvallisesti).

**Huomio:** töiden kansiot (`Documents\OGraf\Jobs`, asennusohjelmassa valittu kansio ja NEXIS-työtila) sisältävät renderöidyt grafiikat, joita sekvenssit käyttävät. Niiden poistaminen hävittää grafiikat aikajanoilta.

## 7. IT:lle: hiljainen asennus

```
OGrafNLE-MediaComposer-Yle-Setup-1.3.0.exe /VERYSILENT /JOBS="\\nexis\OGrafJobs" /GRAPHICS="\\nexis\OGrafLibrary"
```

Kumppaniversio ottaa samat valitsimet (`OGrafNLE-MediaComposer-Partner-Setup-1.3.0.exe`). Jätä `/JOBS` ja `/GRAPHICS` pois koneelta, jossa ei ole NEXISiä. Ilman NEXISiä `/LOCALJOBS="D:\OGrafJobs"` asettaa renderöityjen grafiikoiden kansion (oletus `C:\OGraf\Jobs`). Media Composerin pitää olla suljettuna. Hiljainen poisto: `"C:\Program Files\OGraf NLE\unins000.exe" /VERYSILENT`.

## 8. Asetustiedostot

| Tiedosto | Kirjoittaja | Sisältö |
|---|---|---|
| `C:\ProgramData\OGraf NLE\config.json` | Asennusohjelma (kirjoitetaan uudelleen joka asennuksessa) | NEXIS-polut kaikille koneen käyttäjille |
| `%APPDATA%\ograf-nle\config.json` | Renderer (toimittajan lisäämät grafiikkakansiot) | Yhden käyttäjän omat lisäykset; koneen asetusten päälle |

NEXIS-kansioiden nimet näissä tiedostoissa ovat aina `nexis` (työt) ja `nexis-graphics` (kirjasto). Sekvenssit tallentavat nimet, eivät polkuja, joten sekvenssi aukeaa millä tahansa koneella, joka on asennettu samoilla työtiloilla.

**Levytila.** Jokainen *Save & Render* ja jokainen trimmaus renderöi grafiikan uudelleen, ja jokainen renderöinti on kansiollinen PNG-ruutuja. Renderer siivoaa itse muutaman tunnin välein kaikista työkansioista, joihin se pääsee:

- **Vanhat renderöinnit**, joita mikään ei ole käyttänyt 7 päivään, poistetaan. Kunkin grafiikan uusin renderöinti ja sitä edellinen säilyvät aina, samoin kaikki, mitä Media Composer on näyttänyt tai mitä Premiere-projekti käyttää. Pidempää säilytystä varten aseta asetustiedostoon `"revisionKeepDays": 30` (`0` säilyttää kaiken).
- **Grafiikat, joita mikään ei ole käyttänyt 30 päivään, arkistoidaan:** niiden ruudut poistetaan, ja se, mitä uudelleenrenderöintiin tarvitaan, säilyy (muutama kt). Kun sekvenssi käyttää grafiikkaa taas, se palautetaan automaattisesti: renderöidään uudelleen samaan kansioon, yleensä sekunneissa. Siihen asti Media Composer näyttää efektin alla olevan kuvan; *Render effect* odottaa sitä. Grafiikan pohjan pitää olla yhä grafiikkakirjastossa. 30 päivää muutetaan asetuksella `"archiveAfterDays"` (`0` ei arkistoi koskaan).
- **Ilmoitusalueen kuvake → Disk usage…** listaa kaikki grafiikat koon ja viimeisen käytön mukaan. Valittuja voi arkistoida, palauttaa tai poistaa käsin; *Select unused for more than N days* valitsee vanhat. Poisto on lopullinen: grafiikkaa käyttävät klipit menevät offline-tilaan.

    Löydät sen näin: OGraf-kuvake on sininen rengas ilmoitusalueella kellon vieressä. Windows piilottaa sen usein: napsauta **^**-nuolta (*Näytä piilotetut kuvakkeet*) ja **napsauta OGraf-kuvaketta hiiren oikealla painikkeella**. Vedä kuvake tehtäväpalkkiin, niin se pysyy näkyvissä. (Tehtäväpalkin oma OGraf-kuvake, joka näkyy editorin ollessa auki, avaa vain Windowsin oman valikon.)

    ![OGrafin ilmoitusalueen valikko, avattu kellon vieressä olevista piilotetuista kuvakkeista: New graphic…, Recent graphics, Import SPX Pack…, Open jobs folder, Disk usage…, Graphics libraries, Open config folder, Open log file, Service on port 47800, Quit OGraf renderer](images/ograf-tray-menu.png)

Jos levy on täyttymässä, OGraf-editorin *Revisions*-kohdan **Remove old renders…** säilyttää tällä koneella (ei NEXISissä) vain kunkin grafiikan uusimman renderöinnin; viimeisen vuorokauden aikana käytetty säilyy.

## 9. Ongelmatilanteet

| Ongelma | Mitä tarkistaa |
|---|---|
| *OGraf Graphic* puuttuu Effect Palettesta | `C:\Program Files\Avid\AVX2_Plug-Ins\OGrafNLE.avx` on olemassa, ja Media Composer on käynnistetty uudelleen asennuksen jälkeen. Efektin lokissa pitäisi olla rivi *registered plug-in*. |
| Grafiikka ei näy V2:lla | Monitorikuvakkeen (silmä) pitää olla V2:lla, ei V1:llä. |
| "The OGraf renderer isn't running" | Käynnistä *OGraf Renderer* Käynnistä-valikosta ja katso, käynnistyykö se. Jos käynnistyy, asenna uudelleen korjataksesi efektin yhteyden siihen. `rendererCommand`-rivi tiedostossa `%APPDATA%\ograf-nle\config.json` (kehitysasennuksen jäänne) ohittaa asennetun rendererin: poista se. |
| "Can't be rendered for this sequence format" | Sekvenssin formaattia ei tueta (esimerkiksi 29,97 fps tai 720p). Ks. kohta 4.2. |
| Grafiikkavalitsin on tyhjä | Grafiikkakirjastoa ei ole: anna se asennusohjelmassa tai lisää kansio (kohta 4). Pysty- ja neliösekvensseissä näkyvät vain kyseiseen kokoon tehdyt grafiikat. |
| Editori-ikkuna ei tule näkyviin | Se voi olla muiden ikkunoiden takana tai toisella näytöllä. Napsauta *Editing in OGraf* -palkkia Media Composerin yläreunassa. |
| Editorissa lukee *Saved on this computer* | NEXISiin ei saatu yhteyttä, kun grafiikka tehtiin. Siirrä se, kun NEXIS palaa (osio 3). |
| Grafiikoita ei siirretty NEXISiin | Editorissa auki olevat tai vielä renderöityvät grafiikat ohitetaan. Sulje editori ja käytä ilmoitusalueen kuvaketta: *Move N graphics to nexis…*. |
| Trimmauksen jälkeen näkyy hetken vanha grafiikka | Normaalia toiston aikana: uusi pituus renderöityy taustalla (muutama sekunti) ja näkyy, kun se on valmis. |
| OGraf-grafiikoiden toistosta putoaa ruutuja | Renderöi efektit: merkitse In/Out ja valitse **Render In/Out**, tai valitse efektit ja renderöi ne. Renderöidyt efektit toistuvat sulavasti. Renderöinti odottaa taustalla vielä renderöityviä grafiikoita. |
| Grafiikka ei vielä näy *Save & Render* -painalluksen jälkeen | Se renderöityy vielä taustalla (sen palkki *OGraf rendering* -ikkunassa ei ole vielä vihreä). Siirrä toistopäätä, kun se on valmis. Kun Media Composer toistaa OGraf-grafiikkaa, taustarenderöinti pysähtyy siksi aikaa. |

**Lokit** (liitä ne ongelmailmoitukseen):

- Efekti: `%APPDATA%\ograf-nle\avid-avx.log`
- Renderer: `%APPDATA%\ograf-nle\electron-data\ograf-renderer.log` (ilmoitusalueen kuvake → *Open log file*)
- Asennusohjelma: `%TEMP%\Setup Log <päivä> #<n>.txt`

Asennusohjelman kääntäminen lähdekoodista (kehittäjät, yksityisessä ograf-nle-yle-repositoriossa): `installer\build-mediacomposer.ps1 -AvidSdk <kansio> -Version 1.3.0`, kumppaniversio lisäämällä `-Partner` (vaatii Avidin AVX2 SDK:n, Visual Studio 2022:n, Node.js:n ja Inno Setup 6:n).
