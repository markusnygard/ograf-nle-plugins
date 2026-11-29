<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# SPX Packien tuonti DaVinci Resolve 21:een (Windows, macOS, Linux)

Toimittajille ja pääkäyttäjille, jotka haluavat SPX-ajolistat DaVinci Resolveen. Ohje kattaa kaiken latauksesta ensimmäiseen titleen aikajanalla. English version: [install-resolve.md](install-resolve.md).

**Opetusvideo (YouTube):** [SPX Packien tuonti DaVinci Resolveen](https://youtu.be/ZXUri6UvoIo)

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

- Renderer (macOS:lle ja Linuxille versio 1.2.1 tai uudempi, Windowsille 1.1.0 tai uudempi):
    - Windows: `OGrafRenderer-Windows-<versio>.exe`
    - macOS: `OGrafRenderer-macOS-AppleSilicon-<versio>.dmg` (Apple silicon: M1 ja uudemmat) tai `OGrafRenderer-macOS-Intel-<versio>.dmg` (Intel)
    - Linux: `OGrafRenderer-Linux-<versio>.deb`
- `OGraf_SPX_Import.py`

## 3. Rendererin asennus

Rendereriä ei tarvitse asennuksen jälkeen käynnistää itse: skripti käynnistää sen tarvittaessa.

### Windows

Jos koneelle on asennettu **OGraf NLE for Media Composer** 1.1.0 tai uudempi, ohita tämä: renderer sisältyy siihen.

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

1. Avaa Resolvessa projekti ja aikajana, jolle grafiikat tulevat. Aikajanan koko ratkaisee, mitkä grafiikat sopivat: 1920×1080, 3840×2160, pysty 1080×1920 tai neliö 1080×1080.
2. Valitse **Workspace → Scripts → OGraf_SPX_Import**.
3. Ensimmäisellä kerralla renderer käynnistyy (muutama sekunti; ilmoitusalueelle, macOS:ssä valikkoriville, tulee OGraf-kuvake).
4. Tiedostonvalintaikkuna avautuu. **Se voi avautua Resolven taakse**: jos mitään ei näy, katso tehtäväpalkista (macOS: Dockista tai Cmd+Tab). Valitse `.spxpack`-tiedosto.
5. Raportti-ikkuna näyttää ajolistoittain, mitä tuotiin ja mitkä grafiikat jäivät tuomatta ja miksi. Napsauta **OK**.

## 6. Titlejen käyttö

1. Avaa **Media Poolista** aikajana **OGraf SPX - \<projekti\> \<ajolista\>**. Jokainen ajolista saa oman aikajanansa siihen projektiin, johon toit, samankokoisena kuin auki ollut aikajana. Kohteet ovat ajolistan järjestyksessä (`01 …`, `02 …`). Oma aikajanasi pysyy auki.
2. Kopioi title sieltä editiisi. Sen tekstit on valmiiksi täytetty. Muuta niitä **Inspectorissa**.
3. Titlet ovat 20 sekunnin mittaisia. Trimmaa niitä lyhyemmiksi aikajanalla. Yli 20 sekunnin mittaisiksi niitä ei voi pidentää.

Titlet kuuluvat vain tähän projektiin: ne eivät näy kohdassa *Effects → Titles*, joten muut projektit eivät näe niitä. Niiden tiedostot säilytetään kansiossa, jota Resolve ei listaa (osio 8).

Jos ajolistaa ei saatu aikajanalle, raportti kertoo syyn, ja sen titlet ovat sen sijaan kohdassa **Effects → Titles → OGraf SPX - …**, kuten julkaisussa 1.3.0 ja vanhemmissa. Jos kategoria puuttuu, käynnistä Resolve uudelleen.

### Mitä ei tuoda

Raportti kertoo syyn jokaiselle:

| Syy | Mitä se tarkoittaa |
|---|---|
| Made for live playout only (realtime) | SPX-pohja toimii vain suorassa lähetyksessä. Resolve toistaa vain grafiikoita, jotka tukevat ei-reaaliaikaista renderöintiä. Pyydä pohjan tekijältä ei-reaaliaikainen versio. |
| Not made for this timeline's size | Esimerkiksi vaakagrafiikka pystyaikajanalla. Tuo uudelleen oikean kokoiselta aikajanalta. |
| No graphic | Ajolistan kohteella ei ole pohjaa. |

### Uudelleentuonti

Kun pack on muuttunut, tuo se uudelleen: saat uuden aikajanan, **OGraf SPX - … 2**. Aiemmalta aikajanalta jo käytetyt titlet toimivat edelleen; poista se aikajana, jos et enää tarvitse sitä.

### Titlejen poistaminen kohdasta Effects → Titles

Resolvessa itsessään titleä ei voi poistaa: Effects-kirjastossa hiiren oikea painike tarjoaa vain *Add to Favorites*. Resolve listaa jokaisen levyllä olevien titles-kansioidensa titlen, kaikissa projekteissa. Poistaaksesi titlen poista sen kansio sieltä. Tämä koskee käsin asennettuja OGraf-grafiikoita ja julkaisulla 1.3.0 tai vanhemmalla tuotuja titlejä (`OGraf SPX - …` -kansiot).

1. Tarkista, ettei mikään aikajana käytä titleä. Aikajanalla oleva title vain osoittaa kansioon: jos kansio on poistettu, title lakkaa renderöitymästä.
2. Lopeta Resolve.
3. Avaa kansio, jossa title on. Se on jokin näistä:

    | | Kaikille käyttäjille (vaatii ylläpitäjän oikeudet) | Vain sinulle |
    |---|---|---|
    | Windows | `C:\Program Files\Blackmagic Design\DaVinci Resolve\Fusion\Templates\Edit\Titles`<br>`C:\ProgramData\Blackmagic Design\DaVinci Resolve\Fusion\Templates\Edit\Titles` | `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Templates\Edit\Titles` |
    | macOS | `/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Templates/Edit/Titles` | `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Templates/Edit/Titles` |
    | Linux | `/opt/resolve/Fusion/Templates/Edit/Titles` | `~/.local/share/DaVinciResolve/Fusion/Templates/Edit/Titles` |

4. Poista titlen kansio, esimerkiksi `Breaking-News`. Kaikkien käyttäjien kansioissa Windows pyytää ylläpitäjän oikeuksia (macOS ja Linux: salasanaasi).
5. Käynnistä Resolve. Title on poissa kohdasta *Effects → Titles*.

## 7. Päivittäminen

1. Asenna uusi renderer vanhan päälle: Windowsissa käynnistä uusi `OGrafRenderer-Windows-<versio>.exe`; macOS:ssä lopeta OGraf Renderer (valikkorivin kuvake → *Quit*) ja vedä uusi Ohjelmat-kansioon vanhan tilalle; Linuxissa `sudo apt install ./OGrafRenderer-Linux-<versio>.deb`.
2. Jos julkaisussa on uusi `OGraf_SPX_Import.py`, kopioi se vanhan päälle (osio 4). Jos sinulla on vielä julkaisun 1.2.1 tai vanhemman `OGraf SPX Import.py`, poista se: muuten valikossa on tuonti kahdesti.

## 8. Poistaminen

1. Poista `OGraf_SPX_Import.py` Resolven skriptikansiosta (osio 4):
    - Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility`
    - macOS: `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility`
    - Linux: `~/.local/share/DaVinciResolve/Fusion/Scripts/Utility`, tai `/opt/resolve/Fusion/Scripts/Utility`, jos asennettu kaikille käyttäjille
2. Poista renderer:
    - Windows: *Asetukset → Sovellukset → Asennetut sovellukset* → **OGraf Renderer** → **Poista asennus**. (Ei, jos Media Composer käyttää sitä: silloin renderer kuuluu sovellukseen **OGraf NLE for Media Composer**.)
    - macOS: lopeta OGraf Renderer ja siirrä se Ohjelmat-kansiosta Roskakoriin. (Ei, jos Premiere Pron OGraf-paneeli käyttää sitä.)
    - Linux: `sudo apt remove ograf-renderer`
3. Tuotujen titlejen tiedostot jäävät kansioon `OGraf SPX Titles\<Resolve-projekti>\<aikajana>`. Säilytä ne niin kauan kuin projektit käyttävät niitä; projektin kansion voi poistaa, kun projekti poistetaan:
    - Windows: `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\OGraf SPX Titles`
    - macOS: `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/OGraf SPX Titles`
    - Linux: `~/.local/share/DaVinciResolve/OGraf SPX Titles`

    Julkaisulla 1.3.0 tai vanhemmalla tuodut titlet ovat `OGraf SPX - …` -kansioita Resolven titles-kansiossa (`…\Fusion\Templates\Edit\Titles`). Ne näkyvät kohdassa *Effects → Titles* kaikissa projekteissa. Poista ne kansiot, kun mikään projekti ei enää käytä niitä (osio 6, *Titlejen poistaminen kohdasta Effects → Titles*).

## 9. Ongelmatilanteet

| Ongelma | Mitä tarkistaa |
|---|---|
| *OGraf_SPX_Import* puuttuu valikosta *Workspace → Scripts* | Tiedosto on `Utility`-kansiossa (osio 4), sen pääte on `.py`, ja Resolve on käynnistetty uudelleen. |
| "The OGraf renderer is not running, and it isn't installed at …" | Asenna renderer (osio 3). |
| "This OGraf renderer is too old for Resolve titles" | Asenna renderer 1.1.0 tai uudempi. |
| "The OGraf renderer did not start within 40 seconds" | Käynnistä *OGraf Renderer* itse (Windows: Käynnistä-valikko; macOS: Ohjelmat; Linux: sovellusvalikko tai `ograf-renderer` päätteessä) ja aja tuonti uudelleen. Linuxissa `ograf-renderer` päätteessä näyttää myös, miksi se ei käynnisty. |
| macOS: "Apple ei voinut varmistaa…" / "on vahingoittunut" | Salli sovellus kerran (osio 3, macOS). |
| Valikkokohdan valinnan jälkeen ei tapahdu mitään | Tiedostonvalintaikkuna on Resolven takana: katso tehtäväpalkista (macOS: Dockista). |
| Raportissa lukee *could not put them on a timeline* | Titlet ovat sen sijaan kohdassa *Effects → Titles*: käynnistä Resolve uudelleen ja tuo uudelleen, niin ne tulevat aikajanalle. |
| Titlet eivät näy kohdassa *Effects → Titles* | Ne ovat aikajanalla Media Poolissa (osio 6). Titlet, joita ei saatu aikajanalle: käynnistä Resolve uudelleen. |
| Jokaisesta grafiikasta lukee *Not made for this timeline's size* | Avaa sen kokoinen aikajana, jolle grafiikat on tehty, ja tuo uudelleen. |

**Lokit** (liitä ne ongelmailmoitukseen):

- Tuonti: Resolven **Workspace → Console** näyttää skriptin viestit.
- Renderer (ilmoitusalueen kuvake → *Open log file*):
    - Windows: `%APPDATA%\ograf-nle\electron-data\ograf-renderer.log`
    - macOS: `~/Library/Application Support/ograf-nle/electron-data/ograf-renderer.log`
    - Linux: `~/.config/ograf-nle/electron-data/ograf-renderer.log`
