<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# OGrafin asennus Premiere Prohon (Windows, macOS)

Pääkäyttäjille, jotka ottavat OGraf-grafiikat käyttöön Premiere Pro -työasemalla. Ohje kattaa kaiken latauksesta ensimmäiseen grafiikkaan aikajanalla. English version: [install-premiere.md](install-premiere.md).

**Opetusvideot (YouTube):** [OGraf Premiere Prossa](https://youtu.be/VPChZj0eSaU) · [OGraf Renderer ja SPX Packit](https://youtu.be/YokLnq-AzaQ)

**Tilanne (28.11.2026): pilotti.** Paneeli toimii Premiere Pro 27.0:ssa Windowsissa. Se asennetaan nyt omalla asennusohjelmallaan, joka on testattu, mutta sillä asennettua paneelia ei ole vielä avattu Premieressa. Myöskään paneelin uusimman version kaikkia ominaisuuksia ei ole vielä kokeiltu Premieressa. **macOS: ei vielä kokeiltu oikealla Macilla**, ei rendereriä eikä paneelia. Ilmoita kaikesta, mikä ei toimi (katso *Lokit* lopusta).

Premiere-työasema tarvitsee kaksi osaa:

| Osa | Asennetaan | Kuka asentaa | Järjestelmänvalvojan oikeudet |
|---|---|---|---|
| OGraf Renderer | Kerran koneelle. Windows: `C:\Program Files\OGraf NLE\Renderer`. macOS: `/Applications/OGraf Renderer.app` | Sinä (pääkäyttäjä) | Kyllä |
| OGraf-paneeli | Kerran jokaiselle **käyttäjälle**, käyttäjän omaan profiiliin. Windows: asennusohjelmalla `OGraf-Premiere-Setup-<versio>.exe`. macOS: tiedostosta `OGraf-Premiere-<versio>.ccx` | Jokainen toimittaja omilla tunnuksillaan, tai IT kaikille (osio 4) | Ei |

Renderer on editori-ikkuna, joka renderöi grafiikat kuvatiedostoiksi. Paneeli on *OGraf*-paneeli Premieressa aikajanan vieressä. Toimittajat käyttävät molempia ilman järjestelmänvalvojan oikeuksia.

## 1. Ennen kuin aloitat

Tarvitset:

1. Jonkin näistä:
    - Windows 10 tai 11, 64-bittinen.
    - macOS, Apple silicon tai Intel. *Ei vielä kokeiltu oikealla Macilla.*
2. Premiere Pro 25.6 tai uudempi (testattu versiolla 27.0 Windowsissa) sekä Creative Cloud -sovelluksen.
3. Järjestelmänvalvojan oikeudet koneeseen rendereriä varten.

Node.js:ää ja Gitiä ei tarvita.

## 2. Lataus

Avaa [ograf-nle-plugins-repositorion Releases-sivulta](https://github.com/markusnygard/ograf-nle-plugins/releases) uusin julkaisu ja lataa *Assets*-kohdasta:

| | Windows | macOS |
|---|---|---|
| **Renderer** | `OGrafRenderer-Windows-<versio>.exe` | `OGrafRenderer-macOS-AppleSilicon-<versio>.dmg` (Apple silicon: M1 ja uudemmat) tai `OGrafRenderer-macOS-Intel-<versio>.dmg` (Intel) |
| **Paneeli** | `OGraf-Premiere-Setup-<versio>.exe` | `OGraf-Premiere-<versio>.ccx` |

(Windowsissa `.ccx`-tiedostoa tarvitsee vain IT Adobe Admin Consolea varten: katso osio 4.)

## 3. Rendererin asennus

Sulje ensin Premiere Pro. Rendereriä ei tarvitse käynnistää koneen käynnistyessä: paneelissa on **Start renderer** -painike.

### Windows

Jos koneelle on jo asennettu **OGraf NLE for Media Composer**, ohita tämä: renderer sisältyy siihen. (Rendererin asennusohjelma ei suostu asentumaan sen päälle.)

1. Käynnistä `OGrafRenderer-Windows-<versio>.exe`.
    - Windows kysyy, sallitaanko **tuntemattoman julkaisijan** sovellus (asennusohjelmaa ei ole allekirjoitettu): napsauta **Kyllä**.
    - Jos Windows SmartScreen estää sen ensin: napsauta **Lisätietoja → Suorita silti**.
2. Käy asennusohjelma läpi ja napsauta **Valmis**. Se asentuu kansioon `C:\Program Files\OGraf NLE\Renderer` ja lisää Käynnistä-valikkoon kohdan **OGraf Renderer**.

Renderer toimii ilmoitusalueella (system tray).

### macOS

1. Avaa `.dmg` ja vedä **OGraf Renderer** kansioon **Ohjelmat** (*Applications*).
2. Sovellusta ei ole allekirjoitettu Applen Developer ID:llä, joten macOS estää sen ensimmäisellä kerralla ("Apple ei voinut varmistaa…"). Salli se kerran käsin:
    - Kaksoisosoita **OGraf Renderer** Ohjelmat-kansiossa ja valitse varoituksessa **Valmis**.
    - Avaa *Järjestelmäasetukset → Tietosuoja ja turvallisuus*, vieritä kohtaan *"OGraf Renderer" estettiin…* ja valitse **Avaa silti**, sitten vahvista.
    - Tai Päätteessä: `xattr -dr com.apple.quarantine "/Applications/OGraf Renderer.app"`

Renderer toimii valikkorivillä (OGraf-rengaskuvake), ei Dockissa.

## 4. Paneelin asennus

Paneeli asentuu **yhdelle käyttäjälle**: sille, joka asennuksen tekee. Se menee käyttäjän profiiliin (Windows: `%APPDATA%\Adobe\UXP\Plugins\External`; macOS: `~/Library/Application Support/Adobe/UXP/Plugins/External`). Asenna se toimittajana, älä omilla tunnuksillasi: kirjautuneena sen toimittajan tunnuksilla, joka paneelia käyttää, kerran jokaiselle toimittajalle jokaisella koneella.

### Windows

- Älä käytä *Suorita järjestelmänvalvojana* -toimintoa. Paneeli menisi silloin järjestelmänvalvojan tilille, eikä toimittaja näkisi sitä.

Toimittajana:

1. Sulje Premiere Pro.
2. Kaksoisnapsauta tiedostoa `OGraf-Premiere-Setup-<versio>.exe`.
    - Jos Windows SmartScreen estää sen (asennusohjelmaa ei ole allekirjoitettu): napsauta **Lisätietoja → Suorita silti**.
    - Windows ei kysy järjestelmänvalvojan salasanaa. Jos se kysyy, peruuta: asennus käynnistettiin toisena käyttäjänä.
3. Napsauta **Asenna** ja sitten **Valmis**. Viimeinen sivu kertoo, mille Windows-käyttäjälle paneeli asennettiin.

Asennusohjelma asentaa paneelin Adoben omalla lisäosien asennusohjelmalla ja tarkistaa, että Premiere Pro listaa sen. Jos se epäonnistuu, asennus pysähtyy ja näyttää Adoben viestin, esimerkiksi jos Creative Cloud -sovellus puuttuu. Kansiota ei tarvitse valita, eikä Adoben UXP Developer Toolia tarvita.

Älä kaksoisnapsauta `.ccx`-tiedostoa sen sijaan: Creative Cloud -sovellus kysyy silloin järjestelmänvalvojan oikeuksia ja epäonnistuu ilman niitä (virhe 1002).

### macOS

macOS:lle ei ole asennusohjelmaa: paneeli asennetaan `.ccx`-tiedostosta Adoben omalla lisäosien asennusohjelmalla. Toimittajana:

1. Sulje Premiere Pro.
2. Kaksoisosoita `OGraf-Premiere-<versio>.ccx`. Creative Cloud -sovellus avautuu ja kysyy, asennetaanko lisäosa: valitse **Install** (lisäosa ei ole Adobe Marketplacesta, joten se varoittaa siitä; jatka).
3. Jos Creative Cloud -sovellus kieltäytyy, asenna se Päätteessä samalla asennusohjelmalla:
    ```
    "/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent" --install ~/Downloads/OGraf-Premiere-<versio>.ccx
    ```

### Useille toimittajille tai koneille

IT voi lisätä `.ccx`-tiedoston Creative Cloud -pakettiin Adobe Admin Consolessa, Windowsissa ja macOS:ssä. Se asentuu silloin Adoben sovellusten mukana kaikille käyttäjille, eivätkä toimittajat asenna itse mitään ([Adobe: enterprise distribution](https://developer.adobe.com/premiere-pro/uxp/plugins/distribution/enterprise-distribution)). Windowsissa IT voi myös ajaa komennon `OGraf-Premiere-Setup-<versio>.exe /VERYSILENT` kirjautumisskriptissä tai Intunessa tai SCCM:ssä niin, että asennus tehdään **käyttäjän** kontekstissa. (Niiden oletus, SYSTEM, asentaisi sen ei kenellekään, ja asennusohjelma kieltäytyy toimimasta SYSTEM-tilillä.)

## 5. Paneelin avaaminen Premieressa

1. Käynnistä Premiere Pro ja avaa projekti.
2. Premieressa: *Window → UXP Plugins → OGraf*. Jos valikkokohta on valittuna mutta paneelia ei näy, katso toiselta näytöltä: paneeli voi avautua sinne kelluvana ikkunana. Vedä se välilehdestä paneeliryhmään telakoidaksesi sen.

## 6. Grafiikat ja renderöintien sijainti

Oletuksena:

- grafiikat luetaan käyttäjän kotikansion kansiosta `Documents/OGraf/Library`;
- renderöidyt grafiikat ("työt", jobs) tallennetaan kansioon `Documents/OGraf/Jobs`.

**Grafiikkakansion lisääminen:** ilmoitusalueen kuvake (macOS: valikkorivin kuvake) → *Graphics libraries → Add library folder…*, tai editorin grafiikkavalitsimessa *Add library folder…*. Valitse kansio, jossa on OGraf-grafiikoita (kansioita, joissa on `.ograf.json`-tiedosto).

### Jaettu tallennustila (NEXIS)

Ohita tämä koneella, jossa ei ole NEXISiä.

Kun usean työaseman pitää avata samat projektit, pidä työt ja grafiikat jaetussa työtilassa. Rendererin asennusohjelma ei kysy näitä polkuja, joten luo kaikille koneen käyttäjille tiedosto `config.json` (vaatii järjestelmänvalvojan oikeudet):

- Windows: `C:\ProgramData\OGraf NLE\config.json`
- macOS: `/Library/Application Support/OGraf NLE/config.json`

jonka sisältö on:

```json
{
  "roots": {
    "nexis": { "win32": "\\\\nexis\\OGrafJobs", "darwin": "/Volumes/OGrafJobs" },
    "nexis-graphics": { "win32": "\\\\nexis\\OGrafLibrary", "darwin": "/Volumes/OGrafLibrary" }
  },
  "jobsRoots": ["nexis", "local"],
  "libraryRoots": ["nexis-graphics"],
  "offlineCopies": ["nexis-graphics"]
}
```

- Vaihda polut omiin työtiloihisi: `win32` on Windowsin polku, `darwin` polku, johon työtila on liitetty Macissa. Sama tiedosto toimii molemmissa. JSONissa jokainen `\` kirjoitetaan `\\`. (Pelkkää merkkijonoa `{ "win32": …, "darwin": … }` -muodon sijaan käytetään kaikissa käyttöjärjestelmissä.)
- Pidä nimet `nexis` ja `nexis-graphics` täsmälleen tällaisina. Media Composer -koneet käyttävät samoja nimiä, ja projekteihin tallentuvat nimet, eivät polut, joten projekti aukeaa sekä Windows- että Mac-koneilla.
- Jokainen toimittaja tarvitsee luku- ja kirjoitusoikeuden töiden työtilaan ja lukuoikeuden grafiikoihin.
- Renderer lukee tiedoston jokaisella pyynnöllä: uudelleenkäynnistystä ei tarvita.

Kun NEXISiin ei saada yhteyttä (kannettava pois verkosta, katko):

- uudet grafiikat tallennetaan koneelle (`Documents/OGraf/Jobs`), ja OGraf-editori näyttää merkinnän *Saved on this computer*;
- kun NEXIS palaa, renderer kysyy, siirretäänkö ne sinne (tai myöhemmin: ilmoitusalueen kuvake → *Move N graphics to nexis…*). Niitä käyttävät projektit toimivat edelleen;
- grafiikkakirjastosta pidetään kopio koneella, ja se päivitetään 5 minuutin välein, kun NEXISiin saadaan yhteys.

### Levytila

Jokainen renderöinti on kansiollinen PNG-ruutuja, ja renderer siivoaa itse muutaman tunnin välein. Vanhat renderöinnit, joita mikään ei ole käyttänyt 7 päivään, poistetaan (kunkin grafiikan kaksi uusinta säilyvät aina, samoin kaikki, mitä avoin Premiere-projekti käyttää). **Grafiikat, joita mikään ei ole käyttänyt 30 päivään, arkistoidaan:** niiden ruudut poistetaan, ja se, mitä uudelleenrenderöintiin tarvitaan, säilyy. Kun avaat projektin, joka käyttää sellaista, paneeli huomaa sen sekunneissa ja renderer palauttaa sen samaan kansioon; paneelin loki kertoo *Restoring … archived OGraf graphics*. Jos klippi näyttää sen jälkeen yhä *Media Offline*, valitse se binissä ja käytä *File → Link Media* (ruudut ovat taas paikallaan), tai sulje ja avaa projekti uudelleen. Grafiikan pohjan pitää olla yhä grafiikkakirjastossa. `config.json`-tiedoston `"archiveAfterDays"` muuttaa 30 päivää (`0` ei arkistoi koskaan). NEXISissä aika on vähintään 7 päivää koneen asetuksista riippumatta, koska jokainen työasema arkistoi siellä.

**Ilmoitusalueen kuvake (macOS: valikkorivin kuvake) → Disk usage…** listaa kaikki grafiikat koon ja viimeisen käytön mukaan, ja valittuja voi arkistoida, palauttaa tai poistaa käsin. Poisto on lopullinen: grafiikkaa käyttävät klipit menevät offline-tilaan.

Löydät sen näin: OGraf-kuvake on sininen rengas ilmoitusalueella kellon vieressä. Windows piilottaa sen usein: napsauta **^**-nuolta (*Näytä piilotetut kuvakkeet*) ja **napsauta OGraf-kuvaketta hiiren oikealla painikkeella**. Vedä kuvake tehtäväpalkkiin, niin se pysyy näkyvissä. (Tehtäväpalkin oma OGraf-kuvake, joka näkyy editorin ollessa auki, avaa vain Windowsin oman valikon.) macOS:ssä OGraf-kuvake on näytön yläreunan valikkorivillä.

![OGrafin ilmoitusalueen valikko, avattu kellon vieressä olevista piilotetuista kuvakkeista: New graphic…, Recent graphics, Import SPX Pack…, Open jobs folder, Disk usage…, Graphics libraries, Open config folder, Open log file, Service on port 47800, Quit OGraf renderer](images/ograf-tray-menu.png)

## 7. Toimivuuden tarkistus

1. Avaa sekvenssi tuetussa formaatissa: 1080i50, 1080p25/50, 2160p25/50, pysty 1080×1920 tai neliö 1080×1080 (25 tai 50 fps).
2. OGraf-paneelissa: jos siinä lukee *Renderer: not running*, napsauta **Start renderer**. Ensimmäisellä kerralla Premiere kysyy, saako paneeli avata sen: salli.
3. Napsauta *Add placeholder at playhead*. Aikajanalle tulee paikkamerkkiklippi ja biniin *OGraf graphic* -kohde.
4. Valitse paikkamerkki. Valitse grafiikka, täytä tekstit ja napsauta **Render**. Paikkamerkki korvautuu grafiikalla, kun se on renderöity.
5. Valitse grafiikka, muuta tekstiä ja napsauta **Re-render**. Klippi korvautuu uudella versiolla.
6. Trimmaa grafiikkaa lyhyemmäksi. Noin 2 sekunnin kuluttua paneeli renderöi sen uudelleen uuteen pituuteen.

## 8. Käyttö

- **Uusi grafiikka:** vedä binistä **OGraf graphic** aikajanalle (tai *Add placeholder at playhead*), trimmaa se haluttuun pituuteen, valitse se, valitse grafiikka, täytä kentät, **Render**.
- **Grafiikan muuttaminen:** valitse se, muuta kenttiä, **Re-render**. **Open editor** avaa koko editorin (esikatselu, out- ja step-merkit).
- **Pituus:** trimmaa lyhyemmäksi, niin se renderöityy itsestään uudelleen. Pidentääksesi vedä sen loppua: jokaisessa renderöinnissä on 10 s ylimääräisiä läpinäkyviä ruutuja (*Settings → Room to drag longer*). Pidempään kirjoita pituus paneeliin ja **Re-render**.
- **SPX-ajolistat:** paneelissa *Import SPX Pack…*. Jokainen ajolista näkyy kohteineen. Merkitse In/Out (tai pysäytä toistopää kohtaan) ja napsauta **Place**. Kun ajolistaa ei enää tarvita, avaa se ja napsauta listan lopussa **Remove rundown** ja vahvista napsauttamalla uudelleen. Se poistuu kaikilta, jotka käyttävät samaa töiden kansiota (NEXISissä kaikilta toimittajilta), mutta siitä jo tehdyt grafiikat toimivat edelleen. Saat sen takaisin tuomalla packin uudelleen.

Renderöinti tapahtuu taustalla: voit jatkaa työtä grafiikoiden renderöityessä.

## 9. Päivittäminen

1. **Renderer:** sulje Premiere.
    - Windows: käynnistä uusi `OGrafRenderer-Windows-<versio>.exe`. Se asentuu vanhan päälle.
    - macOS: lopeta OGraf Renderer (valikkorivin kuvake → *Quit*) ja vedä uusi Ohjelmat-kansioon vanhan tilalle.
2. **Paneeli:** kuten asennuksessa, kerran jokaiselle toimittajalle tämän omilla tunnuksilla (tai IT Admin Consolen kautta). Sulje Premiere ja käynnistä uuden julkaisun `OGraf-Premiere-Setup-<versio>.exe` (Windows) tai kaksoisosoita sen `.ccx` (macOS). Se korvaa vanhan version.

Aikajanoilla jo olevat grafiikat toimivat edelleen.

## 10. Poistaminen

1. **Paneeli**, jokaisena toimittajana tämän omilla tunnuksilla:
    - Windows: *Asetukset → Sovellukset → Asennetut sovellukset* → **OGraf for Premiere Pro** → **Poista asennus**.
    - macOS: avaa Creative Cloud -sovelluksen lisäosaluettelo (*Manage plugins*) ja valitse **OGraf**-kohdan vierestä **Uninstall**.
2. **Renderer**, kerran:
    - Windows: *Asetukset → Sovellukset → Asennetut sovellukset* → **OGraf Renderer** → **Poista asennus**.
    - macOS: lopeta OGraf Renderer ja siirrä se Ohjelmat-kansiosta Roskakoriin.
3. Käyttäjien asetukset ja lokit jäävät kansioon `%APPDATA%\ograf-nle` (Windows) tai `~/Library/Application Support/ograf-nle` (macOS); ne voi poistaa.

**Huomio:** `Documents/OGraf/Jobs` (tai NEXISin töiden työtila) sisältää renderöidyt grafiikat, joita projektit käyttävät. Sen poistaminen tekee grafiikoista offline-tilaisia.

## 11. Ongelmatilanteet

| Ongelma | Mitä tarkistaa |
|---|---|
| *Renderer: not running*, eikä **Start renderer** tee mitään | Käynnistä *OGraf Renderer* itse (Windows: Käynnistä-valikko; macOS: Ohjelmat). Jos sitä ei ole, asenna se (osio 3). |
| macOS: "Apple ei voinut varmistaa…" / "on vahingoittunut" | Salli renderer kerran (osio 3, macOS). |
| OGraf puuttuu valikosta *Window → UXP Plugins* | Paneeli asennetaan käyttäjäkohtaisesti: asennettiinko se toisella tilillä (omallasi tai järjestelmänvalvojan)? Tarkista toimittajana kirjautuneena, että OGraf on listattu ja käytössä Creative Cloud -sovelluksen lisäosaluettelossa (*Manage plugins*); Windowsissa myös, että *Asetukset → Sovellukset → Asennetut sovellukset* listaa **OGraf for Premiere Pro**. Jos ei, asenna se toimittajana (osio 4) ja käynnistä Premiere uudelleen. |
| Asennusohjelma ilmoittaa, ettei Adoben lisäosien asennusohjelmaa löytynyt | Asenna ensin Creative Cloud -sovellus ja Premiere Pro. |
| Creative Cloud -sovellus näyttää virheen 1002 | Windows: käyttäjä ilman järjestelmänvalvojan oikeuksia kaksoisnapsautti `.ccx`-tiedostoa. Käytä sen sijaan asennusohjelmaa `OGraf-Premiere-Setup-<versio>.exe` (osio 4). macOS: käytä osion 4 Pääte-komentoa. |
| Paneeli aukeaa mutta ei näy missään | Se voi kellua toisella näytöllä. |
| Grafiikkavalitsin on tyhjä | Lisää grafiikkakansio (osio 6). Pysty- ja neliösekvensseissä näkyvät vain kyseiseen kokoon tehdyt grafiikat. |
| Sekvenssin formaattia ei tueta | Esimerkiksi 29,97 fps tai 720p. Paneelin *Settings*-kohdassa voi asettaa formaatin, jossa grafiikat renderöidään. |
| Editori-ikkuna ei tule näkyviin | Se voi olla Premieren takana tai toisella näytöllä. |

**Lokit** (liitä ne ongelmailmoitukseen):

- Renderer (ilmoitusalueen tai valikkorivin kuvake → *Open log file*):
    - Windows: `%APPDATA%\ograf-nle\electron-data\ograf-renderer.log`
    - macOS: `~/Library/Application Support/ograf-nle/electron-data/ograf-renderer.log`
- Paneeli: `PluginsStorage/PPRO/<versio>/External/org.ograf-nle.premiere/LocalStorage` Adoben UXP-kansiossa: Windows `%APPDATA%\Adobe\UXP\`, macOS `~/Library/Application Support/Adobe/UXP/` (`External`-kansion sijaan `Developer`, jos paneeli on ladattu UXP Developer Toolilla).
- Paneelin *Premiere checks* testaa kaikki paneelin käyttämät Premieren toiminnot testisekvenssillä. *Copy report* kopioi tuloksen leikepöydälle.
