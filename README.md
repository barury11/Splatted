# Splatted

[Otwórz Splatted na Quest 2](https://barury11.github.io/Splatted/). Wybierz **Otwórz zdjęcie lub PLY**, poczekaj na gotową scenę i wybierz **Wejdź do VR**. Demo Apollo 11 zawiera wcześniej obliczoną mapę głębi i uruchamia się bez pobierania modelu. [Fotografia NASA AS11-40-5903](https://images.nasa.gov/details/as11-40-5903).

[Otwórz rekonstrukcję Apollo 11 w 3DGS](https://barury11.github.io/Splatted/#3dgs). Przyciski **Demo ze zdjęcia** i **Demo 3DGS** pokazują ten sam kadr przetworzony obiema metodami. Wariant 3DGS został wcześniej przeliczony modelem SHARP na komputerze. Na goglach pobiera się gotowa scena (około 6 MB).

## Zdjęcie bezpośrednio na goglach

Model Depth Anything V2 Small przewiduje mapę głębi w przeglądarce. Pierwsze uruchomienie pobiera model przez internet. Po analizie pełnego kadru można już wejść do VR. Przy większych zdjęciach model dodatkowo analizuje cztery nakładające się zbliżenia i wyrównuje ich głębię do całej sceny. Jeśli kończy to podczas sesji VR, aplikacja stosuje nową geometrię po wyjściu z sesji. Aparat rejestruje szczegóły koloru w wyższej rozdzielczości niż geometria, dlatego renderer przenosi zdjęcie o dłuższym boku do 2048 px na pochylone splaty Gaussa. Płaskie powierzchnie zajmują większe splaty, a kontury mniejsze. Przy krawędzi głębokość ogranicza zasięg splatu, żeby kolor pierwszego planu nie rozlewał się na tło. Osobna warstwa przedłuża tło za sylwetkami, wykorzystując kolory z dalszej strony krawędzi. Zdjęcie pozostaje na goglach.

## Dokładniejsza rekonstrukcja na komputerze

Opcjonalne studio używa zainstalowanego przez użytkownika programu [Apple SHARP](https://github.com/apple/ml-sharp), który przewiduje parametry przestrzennych Gaussów. Wagi mają [odrębną licencję badawczą Apple](https://github.com/apple/ml-sharp/blob/main/LICENSE_MODEL). Model przy pierwszym uruchomieniu pobiera około 2,8 GB. Obliczenia działają też na CPU i mogą potrwać kilka minut.

1. Zainstaluj SHARP zgodnie z instrukcją projektu, aktywuj jego środowisko i sprawdź polecenie `sharp --help`.
2. W tym samym terminalu uruchom w katalogu Splatted `python studio.py`. Jeśli masz już plik wag, możesz podać `python studio.py --checkpoint ścieżka/do/modelu.pt`.
3. Podłącz Quest przez USB, zaakceptuj debugowanie i uruchom na komputerze `adb reverse tcp:8000 tcp:8000`. W goglach otwórz **http://localhost:8000**. Ten sam adres na komputerze uruchamia podgląd bez gogli.
4. Zostaw zaznaczone **Przelicz zdjęcie na komputerze (SHARP)**, wybierz zdjęcie i poczekaj na komunikat **Scena 3DGS gotowa do zwiedzania**. Studio wysyła zdjęcie przez lokalne połączenie do komputera, odsyła gotową geometrię do przeglądarki i usuwa pliki tymczasowe. Postęp obliczeń widać w terminalu.

Można też przygotować scenę osobno poleceniem `sharp predict -i zdjęcie.jpg -o scena`, skopiować wynikowy plik PLY na gogle i otworzyć go w publicznej wersji aplikacji. Import obsługuje binarny PLY little-endian z kalibracją kamery SHARP. Dla dużych scen importer scala bliskie splaty o podobnej głębokości do maksymalnie 220 tys. grup, uwzględniając ich kolor, przezroczystość i kowariancję. Renderowanie używa osobnej projekcji elips dla każdego oka. W studiu i w demonstracji 3DGS aplikacja odzyskuje detale z oryginalnego zdjęcia na powierzchniach widocznych z pozycji aparatu. Im bardziej zmienia się kierunek patrzenia na powierzchnię, tym większy udział ma kolor przewidziany przez model. Import samodzielnego PLY zachowuje kolory zapisane w pliku.

## Sterowanie i zakres ruchu

Suwak **Siła paralaksy** zmienia wrażenie skali przy wychylaniu i odstęp między widokami oczu od 70% do 140%. Przy 100% kamera zachowuje skalę sceny. Parametr można zmienić przed wejściem do VR bez ponownego przetwarzania zdjęcia.

Na Quest lewy drążek przesuwa, prawy obraca o 30°, a A przywraca widok początkowy. Naturalne wychylenia i kroki działają przez śledzenie gogli. Na komputerze przeciągnij kadr, żeby obejrzeć scenę pod kątem, i użyj WASD do chodzenia. Najwierniejsze widoki powstają blisko pozycji aparatu. Obie metody szacują powierzchnie zasłonięte na zdjęciu. Za obiektem mogą pojawić się braki.

## Hosting

Statyczną aplikację publikuje GitHub Pages z gałęzi `gh-pages`. Zwykły podgląd lokalny uruchomisz przez `python -m http.server 8000 --bind 127.0.0.1`. WebXR wymaga HTTPS lub localhost. [Model głębi](https://huggingface.co/onnx-community/depth-anything-v2-small) · [Transformers.js](https://github.com/huggingface/transformers.js).
