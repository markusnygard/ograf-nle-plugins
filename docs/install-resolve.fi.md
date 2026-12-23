<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# SPX Packien tuonti DaVinci Resolve 21:een (Windows, macOS, Linux)

Toimittajille ja pääkäyttäjille, jotka haluavat SPX-ajolistat DaVinci Resolveen. Ohje kattaa kaiken latauksesta ensimmäiseen titleen aikajanalla. English version: [install-resolve.md](install-resolve.md).

**Opetusvideo (YouTube):** [SPX Packien tuonti DaVinci Resolveen](https://youtu.be/ZXUri6UvoIo). Video näyttää julkaisun 1.3.3 tai vanhemman, jossa titlet menivät kohtaan *Effects → Titles*; nyt ne tulevat Media Poolin biniin (osio 6).

DaVinci Resolve 21 toistaa OGraf-grafiikoita itse, joten niiden näyttämiseen ei tarvita lisäosaa. **SPX Packia** (`.spxpack`) se ei kuitenkaan osaa lukea. Tämä työkalu tekee SPX-ajolistan jokaisesta grafiikasta Resolven oman titlen, johon ajolistan tekstit on valmiiksi täytetty. Mitään ei renderöidä: titlet ovat eläviä grafiikoita, joita muokataan Resolven Inspectorissa.

Työkalussa on kaksi osaa:

| Osa | Mitä tekee | Minne asennetaan |
|---|---|---|
| OGraf Renderer | Lukee SPX Packin ja kirjoittaa titlet | Windows: `C:\Program Files\OGraf NLE\Renderer`. macOS: `/Applications/OGraf Renderer.app`. Linux: `/opt/OGraf Renderer` (asennusohjelmat, vaativat järjestelmänvalvojan oikeudet) |
| Tuontiskripti `OGraf_SPX_Import.py` | Lisää kohdan **OGraf_SPX_Import** Resolven *Workspace → Scripts* -valikkoon | Resolven skriptikansio (ei vaadi järjestelmänvalvojan oikeuksia) |

## 1. Ennen kuin aloitat

Tarvitset:

1. Jonkin näistä:
    - Windows 10 tai 11, 64-bittinen.
    - macOS, Apple silicon tai Intel. *Ei vielä kokeiltu oikealla Macilla.*
    - Linux: Ubuntu 22.04 tai uudempi (tai Debian 12), 64-bittinen Intel/AMD, työpöytäympäristöllä. Tuetuista editoreista vain Resolve toimii Linuxissa: Media Composer ja Premiere Pro ovat vain Windowsille ja macOS:lle.
2. DaVinci Resolve Studio 21 (testattu Studio 21:llä Windowsissa).
3. Järjestelmänvalvojan oikeudet (Linuxissa `sudo`) rendererin asennukseen.
4. Tuotavan SPX Packin (`.spxpack`).

Pythonia, Node.js:ää ja Gitiä ei tarvita: skripti ajetaan Resolven omalla Pythonilla.

## 2. Lataus

Avaa [ograf-nle-plugins-repositorion Releases-sivulta](https://github.com/markusnygard/ograf-nle-plugins/releases) uusin julkaisu ja lataa *Assets*-kohdasta kaksi tiedostoa:

- Renderer (samasta julkaisusta kuin skripti, tai uudempi):
    - Windows: `OGrafRenderer-Windows-<versio>.exe`
    - macOS: `OGrafRenderer-macOS-AppleSilicon-<versio>.dmg` (Apple silicon: M1 ja uudemmat) tai `OGrafRenderer-macOS-Intel-<versio>.dmg` (Intel)
    - Linux: `OGrafRenderer-Linux-<versio>.deb`
- `OGraf_SPX_Import.py`

## 3. Rendererin asennus

Rendereriä ei tarvitse asennuksen jälkeen käynnistää itse: skripti käynnistää sen tarvittaessa.

### Windows

Jos koneelle on asennettu **OGraf NLE for Media Composer**, jonka versio on sama tai uudempi, ohita tämä: renderer sisältyy siihen.

1. Käynnistä `OGrafRenderer-Windows-<versio>.exe`.
    - Windows kysyy, sallitaanko **tuntemattoman julkaisijan** sovellus (asennusohjelmaa ei ole allekirjoitettu): napsauta **Kyllä**.
    - Jos Windows SmartScreen estää sen ensin: napsauta **Lisätietoja → Suorita silti**.
2. Käy asennusohjelma läpi ja napsauta **Valmis**.

### macOS

1. Avaa `.dmg` ja vedä **OGraf Renderer** kansioon **Ohjelmat** (*Applications*).
2. Sovellusta ei ole allekirjoitettu Applen Developer ID:llä, joten macOS estää sen ensimmäisellä kerralla ("Apple ei voinut varmistaa…"). Salli se kerran käsin:
    - Kaksoisosoita **OGraf Renderer** Ohjelmat-kansiossa ja valitse varoituksessa **Valmis**.
    - Avaa *Järjestelmäasetukset → Tietosuoja ja turvallisuus*, vieritä kohtaan *"OGraf Renderer" estettiin…* ja valitse **Avaa silti**, sitten vahvista.
    - Tai Päätteessä: `xattr -dr com.apple.quarantine "/Applications/OGraf Renderer.app"`
3. Renderer toimii valikkorivillä (OGraf-rengaskuvake), ei Dockissa.

### Linux (Ubuntu)

Pääteikkunassa:

```
sudo apt install ~/Downloads/OGrafRenderer-Linux-<versio>.deb
```

`apt` asentaa myös rendererin tarvitsemat kirjastot. Renderer asentuu kansioon `/opt/OGraf Renderer`, ja sen komento on `ograf-renderer`. Sovellusvalikkoon tulee *OGraf Renderer*. Ilmoitusalueen kuvake näkyy työpöydillä, joissa ilmoitusalue on (Ubuntun oletustyöpöydällä on).

## 4. Skriptin asennus

1. Kopioi ladattu `OGraf_SPX_Import.py` Resolven skriptikansioon alla olevan mukaan. Älä nimeä sitä uudelleen: Resolve näyttää sen valikossa nimellä *OGraf_SPX_Import*.
2. Käynnistä Resolve uudelleen, jos se oli käynnissä.

Skripti asennetaan käyttäjäkohtaisesti. Toista tämä vaihe jokaiselle käyttäjälle, joka tuo SPX Packeja.

### Windows

1. Paina Win+R, liitä tämä ja paina Enter:
    ```
    %APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility
    ```
    Jos Windows ilmoittaa, ettei kansiota ole, avaa sen sijaan `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion` ja luo sinne kansio `Scripts` ja sen sisään kansio `Utility`.
2. Kopioi `OGraf_SPX_Import.py` tähän kansioon.

### macOS

Päätteessä:

```
mkdir -p ~/"Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility"
cp ~/Downloads/OGraf_SPX_Import.py ~/"Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility/"
```

### Linux (Ubuntu)

Pääteikkunassa:

```
mkdir -p ~/.local/share/DaVinciResolve/Fusion/Scripts/Utility
cp ~/Downloads/OGraf_SPX_Import.py ~/.local/share/DaVinciResolve/Fusion/Scripts/Utility/
```

Tai Tiedostot-sovelluksella (kansio on piilotettu, koska `.local` alkaa pisteellä):

1. Paina **Tiedostot**-sovelluksessa **Ctrl+L**, kirjoita `~/.local/share/DaVinciResolve/Fusion/Scripts/Utility` ja paina Enter. Jos kansiota ei ole, aja ensin yllä oleva `mkdir`-rivi.
2. Avaa toinen ikkuna (**Ctrl+N**), mene kansioon **Lataukset** (*Downloads*) ja vedä `OGraf_SPX_Import.py` ensimmäiseen ikkunaan.

Jos haluat asentaa sen kaikille koneen käyttäjille, käytä sen sijaan kansiota `/opt/resolve/Fusion/Scripts/Utility` (vaatii `sudo`-oikeudet).

## 5. SPX Packin tuonti

1. Avaa Resolvessa projekti ja aikajana, jolle grafiikat tulevat. Titlet tuodaan tähän projektiin. Aikajanan koko ratkaisee, mitkä grafiikat sopivat: 1920×1080, 3840×2160, pysty 1080×1920 tai neliö 1080×1080.
2. Valitse **Workspace → Scripts → OGraf_SPX_Import**.
3. Ensimmäisellä kerralla renderer käynnistyy (muutama sekunti; ilmoitusalueelle, macOS:ssä valikkoriville, tulee OGraf-kuvake).
4. Tiedostonvalintaikkuna avautuu. **Se voi avautua Resolven taakse**: jos mitään ei näy, katso tehtäväpalkista (macOS: Dockista tai Cmd+Tab). Valitse `.spxpack`-tiedosto.
5. Raportti-ikkuna näyttää ajolistoittain, mitä tuotiin ja mitkä grafiikat jäivät tuomatta ja miksi. Napsauta **OK**.

## 6. Titlejen käyttö

1. Avaa **Media Poolissa** uusi, ajolistan niminen bini. Siinä on yksi title grafiikkaa kohden, numeroituna ajolistan järjestyksessä (`01 …`, `02 …`). Järjestä bini nimen mukaan, niin näet ne tässä järjestyksessä.
2. Vedä title binistä aikajanalle. Sen tekstit on valmiiksi täytetty. Muuta niitä **Inspectorissa**: muutos koskee vain kyseistä klippiä, ei binissä olevaa titleä eikä muita klippejä.
3. Titlet ovat aikajanalle lisättäessä 20 sekunnin mittaisia. Trimmaa ne aikajanalla lyhyemmiksi tai pidemmiksi.

Bini kuuluu tähän projektiin. Jos tarvitset ajolistaa toisessa projektissa, tuo SPX Pack myös sinne.

### Tuo vain packeja, joihin luotat

Grafiikka on pieni ohjelma, ja Resolve ajaa sitä vain vähin rajoituksin: se voi ehkä lukea koneesi tiedostoja. Tuo SPX Packeja vain luotettavilta tekijöiltä. Jos töiden kansio on jaettu, kaikki, joilla on siihen kirjoitusoikeus, voivat myös muuttaa tuotuja titlejä.

### Missä tiedostot ovat

Bini ja aikajanat vain osoittavat titlejen tiedostoihin. **Jos tiedostot poistetaan tai siirretään, titlet muuttuvat mustiksi.** Ne ovat töiden kansiossa, kohdassa `resolve-titles`, jokainen tuonti omassa kansiossaan. Grafiikan koko kansio kopioidaan sinne, joten älä säilytä grafiikan kansiossa yksityisiä tiedostoja:

```
<töiden kansio>/resolve-titles/<ajolista>/<päivä ja aika>/
```

Töiden kansio on se, joka on asetettu OGraf Rendererissä. Jos se on jaetulla levyllä, muut koneet, joilla se näkyy samassa polussa, voivat avata projektin titleineen. Jos se on tällä koneella, titlet toimivat vain täällä.

### Mitä ei tuoda

Raportti kertoo syyn jokaiselle:

| Syy | Mitä se tarkoittaa |
|---|---|
| Made for live playout only (realtime) | SPX-pohja toimii vain suorassa lähetyksessä. Resolve toistaa vain grafiikoita, jotka tukevat ei-reaaliaikaista renderöintiä. Pyydä pohjan tekijältä ei-reaaliaikainen versio. |
| Not made for this timeline's size | Esimerkiksi vaakagrafiikka pystyaikajanalla. Tuo uudelleen oikean kokoiselta aikajanalta. |
| No graphic | Ajolistan kohteella ei ole pohjaa. |

### Uudelleentuonti

Kun pack on muuttunut, tuo se uudelleen: saat uuden binin, `<ajolista> (2)`. Aiempi bini ja aikajanoilla jo olevat titlet pysyvät ennallaan. Kun et enää tarvitse vanhaa biniä, poista se Media Poolissa; sen tiedostot jäävät levylle.

### Titlejen poistaminen

1. Poista titlet tai koko bini Media Poolissa.
2. Tiedostot voi poistaa töiden kansion `resolve-titles`-kansiosta, kun **mikään projekti** ei enää käytä kyseistä tuontia. Ne ovat pieniä (yleensä muutama megatavu tuontia kohden), joten säilytä ne, jos et ole varma.

Ajolistan poistaminen OGraf Rendererissä ei poista näitä tiedostoja.

### Julkaisujen 1.3.3 ja vanhempien titlet

Nämä julkaisut veivät titlet kohtaan *Effects → Titles* nimellä **OGraf SPX - \<projekti\> \<ajolista\>**. Ne toimivat edelleen, eikä uusi tuonti koske niihin. Ne näkyvät kaikissa projekteissa. Poistaminen:

1. Tarkista, ettei mikään aikajana käytä titleä: ilman kansiotaan se lakkaa renderöitymästä.
2. Lopeta Resolve.
3. Poista `OGraf SPX - …` -kansio Resolven titles-kansiosta:
    - Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Templates\Edit\Titles`
    - macOS: `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Templates/Edit/Titles`
    - Linux: `~/.local/share/DaVinciResolve/Fusion/Templates/Edit/Titles`

Julkaisu 1.3.1 piti tiedostonsa `OGraf SPX Titles` -kansiossa Resolven `Fusion`-kansion vieressä (Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\OGraf SPX Titles`). Poista projektin kansio sieltä, kun mikään aikajana ei enää käytä sen titlejä.

## 7. Päivittäminen

1. Asenna uusi renderer vanhan päälle: Windowsissa käynnistä uusi `OGrafRenderer-Windows-<versio>.exe`; macOS:ssä lopeta OGraf Renderer (valikkorivin kuvake → *Quit*) ja vedä uusi Ohjelmat-kansioon vanhan tilalle; Linuxissa `sudo apt install ./OGrafRenderer-Linux-<versio>.deb`.
2. Kopioi julkaisun `OGraf_SPX_Import.py` vanhan päälle (osio 4): skriptin ja rendererin pitää olla samasta julkaisusta. Jos sinulla on vielä julkaisun 1.2.1 tai vanhemman `OGraf SPX Import.py`, poista se: muuten valikossa on tuonti kahdesti.

## 8. Poistaminen

1. Poista `OGraf_SPX_Import.py` Resolven skriptikansiosta (osio 4):
    - Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility`
    - macOS: `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility`
    - Linux: `~/.local/share/DaVinciResolve/Fusion/Scripts/Utility`, tai `/opt/resolve/Fusion/Scripts/Utility`, jos asennettu kaikille käyttäjille
2. Poista renderer:
    - Windows: *Asetukset → Sovellukset → Asennetut sovellukset* → **OGraf Renderer** → **Poista asennus**. (Ei, jos Media Composer käyttää sitä: silloin renderer kuuluu sovellukseen **OGraf NLE for Media Composer**.)
    - macOS: lopeta OGraf Renderer ja siirrä se Ohjelmat-kansiosta Roskakoriin. (Ei, jos Premiere Pron OGraf-paneeli käyttää sitä.)
    - Linux: `sudo apt remove ograf-renderer`
3. Tuodut titlet jäävät töiden kansion `resolve-titles`-kansioon. Säilytä ne niin kauan kuin projektit käyttävät niitä (osio 6, *Titlejen poistaminen*).

## 9. Ongelmatilanteet

| Ongelma | Mitä tarkistaa |
|---|---|
| *OGraf_SPX_Import* puuttuu valikosta *Workspace → Scripts* | Tiedosto on `Utility`-kansiossa (osio 4), sen pääte on `.py`, ja Resolve on käynnistetty uudelleen. |
| "The OGraf renderer is not running, and it isn't installed at …" | Asenna renderer (osio 3). |
| "This OGraf renderer is too old for this script" | Asenna renderer samasta julkaisusta kuin skripti (osio 3). |
| "This OGraf_SPX_Import.py is older than the OGraf renderer" | Asenna skripti samasta julkaisusta kuin renderer (osio 4). |
| "The OGraf renderer did not start within 40 seconds" | Käynnistä *OGraf Renderer* itse (Windows: Käynnistä-valikko; macOS: Ohjelmat; Linux: sovellusvalikko tai `ograf-renderer` päätteessä) ja aja tuonti uudelleen. Linuxissa `ograf-renderer` päätteessä näyttää myös, miksi se ei käynnisty. |
| macOS: "Apple ei voinut varmistaa…" / "on vahingoittunut" | Salli sovellus kerran (osio 3, macOS). |
| Valikkokohdan valinnan jälkeen ei tapahdu mitään | Tiedostonvalintaikkuna on Resolven takana: katso tehtäväpalkista (macOS: Dockista). |
| Titlet eivät ole kohdassa *Effects → Titles* | Ne ovat **Media Poolissa**, ajolistan nimisessä binissä. |
| Title on musta | Sen tiedostot puuttuvat tai niihin ei ole yhteyttä: tarkista, että töiden kansion levy on käytettävissä (osio 6, *Missä tiedostot ovat*). |
| Jokaisesta grafiikasta lukee *Not made for this timeline's size* | Avaa sen kokoinen aikajana, jolle grafiikat on tehty, ja tuo uudelleen. |

**Lokit** (liitä ne ongelmailmoitukseen):

- Tuonti: Resolven **Workspace → Console** näyttää skriptin viestit.
- Renderer (ilmoitusalueen kuvake → *Open log file*):
    - Windows: `%APPDATA%\ograf-nle\electron-data\ograf-renderer.log`
    - macOS: `~/Library/Application Support/ograf-nle/electron-data/ograf-renderer.log`
    - Linux: `~/.config/ograf-nle/electron-data/ograf-renderer.log`
