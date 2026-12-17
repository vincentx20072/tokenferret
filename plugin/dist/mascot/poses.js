// Indexed native-resolution key poses. Each character is a pixel; dots are transparent.
// Trailing transparent pixels and the three rows below the ground are implicit.
export const PALETTE = {
    o: '#352322',
    d: '#48302b',
    s: '#59372d',
    b: '#693f31',
    B: '#7c4c38',
    a: '#905b41',
    A: '#a66c4d',
    n: '#ba805f',
    c: '#b38a70',
    C: '#d6ad89',
    e: '#e9c5a1',
    E: '#f8dbba',
    W: '#ffedd1',
    p: '#8d5054',
    P: '#cf817f',
    i: '#edab96',
    k: '#271e20',
    r: '#753225',
    R: '#9c4630',
    F: '#be5337',
    f: '#db704a',
    g: '#80501f',
    G: '#af7433',
    y: '#dc9a39',
    Y: '#f5ba49',
    h: '#ffde79',
    H: '#fff2b0',
    t: '#374e4a',
    T: '#597d70',
    l: '#83b1a0',
    L: '#bed9c3',
};
export const KEY_POSES = {
    idle: `
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
...........................................................kks..Ye
........................................................kkhobohksHTo
....................................................sddbbdYTTTbBnbCdk
...................................................oEEEeooaEabCskkbrk
..................................................kEEPnCdaGgarrkBBkd
..................................................bEPPasGggbsbkEEEEA
..................................................BEPnbdgGksBceeseEck
.................................................kbePPBaBkcEEBsdoobbd
.................................................doCeAkaopEebddcksdssk
.................................................kskeEBBdeEbbskakkdsdECo
.................................................dsdobbkaEEbssdsodbeeeRR
.................................................odbbbkBiEEeCbssaEeEEEeo
.................odbbbbbd........................kddsksbCeeeEEeeEesEECC
...............odsbsssssbd.......................sodkdbbscCCeeEeeEeeEb..s
..............dsssdsdddodb.............rRRFFr.....okssbbcncccccccccnk
.............dsssdddo...kdo.............dRRRRRo.rkdsbbbBeccAAabk
............ddssdo.......oo.............rrRRRrrorrdsbbbCeeCcnk
...........oddsdo......................RrrrrrRrrrRssbbbeeeCcc
..........oddsdo......................rr....odorRrFRbBbeeeeCo
.........odddso..............oobBBdoo......kdkkkRFRRRoCeEeCA
.........ddddo.............kBBBBBBBbbskko..osdddoRRRFFRkcccko
........oddddk............dbBBBBBBbbbdBbsooBBksbokRRRRRRFRrro
........ddddd............bBBBbBBbbbbbBBsssaaksbBBdkRRRRRRRRro
........ddddd..........osbBBbBBbbbbboBBdbkBBobBbBBsoRRRrrrrk
.......oddddk.........osbBbbbbbboABkYYYsdBBkbbbbbBbdkRRRrdrk
.......oddddo.........dsbbBbbbbboakYYggrkgBobbbbBBbbAkrRRRrk
.......kddsdo........osbbbbBbsbdaBansdGGosbsbbbbbbBbenoRRRr
.......oddddd........obsbbBbBbsosaBaAaaBbrosbbbbbbbdeeAorr
........ddddd.......kdsbbbbbbbdkBskygBgbbsobsbbbbbbdeeCnro
........oddddk......kdbbbbbbbboBBBdgosdbBkoosbbbbbsCeecaoo
........koddddk...ookdbbbbbbbboBBBaaBBBBbkdkbbbbbbsCCCAokk
........kodddddokkodkobsbbbbbbdkssabBBBBBoddbbbbbsncnco
.........oooddddddookdsbbbsbbsdookkkdodbkoodbbbbbkAAbo
..........kooodddoookdssbbbssokooooooookdAoobbbbdakkod
...........kodddooooksssbsddokkkkkkooooaaAaosbbskkoook
.............kkoookkdssssookkoook..kkodosakosssd.koook
...................odddokkkooook......kk...kssso.koook
...................odsoo...koookk..........ksssk..oook
..................oddsbk....kooooo.........ksssk..koodkk
..................kdBBkaa....kkkkkk........ksboaB..oobAas
...................kkkkkk...................ksBBok..kkkkk`,
    searching: `
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
.
....................ddd
................odbbbssbd
.............ddbbssssdddb
............dsbsssdoo..do
...........dssssddk
..........dssssdoo..............dbo............rrr
.........ossssdo...........oodBBasBbso......dRRRFFFr
........ossssdo..........osBBBBBBBBBBbsok..sddRrRRRRd
.......ossssdk.........osBBBBbbBbbBbbboaas.....krRRFr....oo
.......dsssdo.........osbBBbbBbbbbbbbdaaodko.oRrkrRRRkoBasBao.oeek
.......dssso.........osBBbBBbbBbbbbbdBBksbborRRRRoRrroBBbBbBBdkBACk
......osssdk........osbBbbbbbbbbbBaoGYeabsdBdkRRRrrRrdbBbsceEdbboao.oA
......dssdoo.......kobbbBbbbbbbbkadhhrYGYoaBkkkoRRdRrdbbkEEneekrETkAaCn
......ddsdk........ksbbbbbbsbbbdBBabgYheoBaoobdorRrRFsbbbEPPAnoghTLokGos
.....oddsdo.......kobbbbbbbsbddooBaAAAnoogbobBBBorrFFdbdcePAddGgaaTkksea
.....oddsddo......kssbbbbbbbdookBooWaRBBdbkbbbBBBkrFFobsbeAdoGgoagEnkbgh
.....odsssdo.....oosbbbbbbbsoooBBBoGkAAkbdobbbbBBskRRobbkCnagsookssoBdro
.....kddsssdk..kokksbbbbbbbdookBBBabBbbABkbbbbbbbbkRRodbdoBbssaecbBBBBb
......oddsdddooddodsbbbsbbboooosbbaoBBBbbdbbsbbbbboRRrsbrbBkceeeeEEEBak
......kodddddddookobbbbbbsdkooookkbbBBAbkdbsbbbbbbkrRFookaBeeeeBEEeeeEk
.......oooddddddokssbsbbsdkdAaBookkkkkdbossdbbbbbdorrRkAbeeeesssssEeEEk
........kooooodokosssbssdkaakkkkkoooookobAAkbbbbbkorrrroACeeEsddkkssEa
..........kkookkdssssodkkkkook...kooodAAAAsossbbsk.krdrdknCeebsoEeksEs
...............kssddkk..kkook......kobaAAaBkdbbbbs..sdodkoneeesdokossk
...............dssdo....oooookkko....kkoskkkkdsbbbs.......kACeeesdosbk
..............kdsokk.....koooooook........oookdssbbsd.......banbEcEAbd
..............kdbaBoo......kkkkkkk.........kookkodsssbaa......kbeeeEEC
...............kookok............................kkdsbakk.......dceEbFk
................okoo..............................koook...........dooo`,
    processing: `
.
.
.
.
.
.
.
.
.
.
.
.
............................................doo.........oo
..........................................baEEEesokoYYooCCPd
..........................................AEPPcecbGaLtokskkk
.........................................dECPArnBkgGTLkCbkHob
........................................odEPnsbdGhgGBTThgghLkk
.......................................odsenabbrGragGehgkkgbTy
.......................................ksoCisBBbdoobsbgobdgRsy
.......................................obdkoaBoaaecskkBeAbksrk
......................................odsboBBoEeEeeEEeeEEBCds
......................................oodsgdaAeEcbbsbBEeeEecb
.......................................dbskCeEedsssdkdBEeEAo
.......................................dobbseeeEbsdCCkdbEeso
......................................kosbbbceEeAbsCkkdbbbe
......................................obsbbbccEEEcsokkdbbkk
......................................kdbsbBCAceEeeAssbbbk
.....................................doodsbCenaaceEceeeeco
...................................rRorrdbbbeCcAakBnEeeEnF
..................................rrrrrRFkdbeeCBAk..kCCCsk
..................................dRrrrrrRRkCeCca
...................................oRorRRrFFRkkbars.....aghh
..................................oRrroorFFRrRFFrRd....byGGyY
..................................RRRokookkRFRrrrro....sYYygy
.................................rRRRokosbBsrRRrrro....yYyyGG
.................................rRRrokosbbBboRRRRo..knkygYy
..................................rFr.kosbbBBdorRro.kBABsgba
..................................rro..ddbbbBBosrro.bbsaksos
.................................drd...dddbbbbsbsokBbbaooobk
.................................o....kdsobbbbbooBbbbbkoook
.......................dbbbo.........oossbobbbbBbbbbbkooo
....................osbbssdd........dddssBsdbbbbbbbsooooo
...................dsbssd..........ososbsBBkdsbbbbdooook
..................osssso..........dodssbkaBoodssookoook
.................osssso..........AaohYGdaabddkook.koo
................odssso..........kAbyYRHhoaksBaAaa
................dsbsd..........oaBanAssbnsdseccna
...............odsssk.........ookBBAABaAbssseCCck
...............osssdk........ksobokgeAasbkbBeeCCk
...............osssd.........odkBBssksBABkdCeeeCk
..............odssss........osskBBbAdBBbbdBdeeeCko
..............odssss........kdbkBBAasBaBbbBBbCCCodd
..............oddssso.......osbokkokkoooobbBBaeCodso
..............kossssdo......dsssdoooooodbbbbboCcodsk
...............kodsssdk.....ddssbssssbbbbbbbboccoddk
................oddsssoo....kddsbbbbbbbbbbbbsBnBodd
................koddsssdok..kosssbbbbbssbsbsoAnkodo
.................kodddddddddooddsssssssssssddaoookod
..................kododdddoookooddssddosskkbbbdkodsbBk
....................kooooooooookoooookdsssbbasabdddbdo
.......................kkkkkkkkkkkkkkkkkkkkkkkkk`,
    discovery: `
.
.
.
.
.
.......................................ahkks................ddr
.......................................oggagk..............cYYYd
...................................oYoogokkksdk...........bYGyGYd
...................................YlTTHgbcEEeedooAFk.....GGYYYYo
...................................rhhhGaBEEbbbbbsEne.....GGYYYYo
..................................osbggosEnskkddbEEee.....dGyGhG
..................................dkdbddCEskWkkdeeeBk......sGRgg
.................................eECdgoBEcbdEkdeEEcc
................................EEeBdokbEBbssseeorrk
...............................dEPAodBkaEbsbbEeeeoak
...............................aEPPasgkAECCEeEEeeeC
...............................BECPnBaksEEEEeeEEeB
...............................kCEiCeBkBEEEEEecca
................................kBcenbkCBeCeccAAs
.................................ookobkbbbccccnc
..................................kodsksbbBeeCeCk.......ob....sk
...................................odddssbbBEeeEks....sAaB..sksk
.....................................kddsbbbCeorRRo...BaBd.kdso
......................................kodskkFFFFFro...bbsooooo
.......................................okRFFRRrdsor..sbdk.ooo
................................rrrrddorrsrRRFFRFRRodbbsooook
...............................rFRRrrodrrRrkkkoksrdBbbbkoooo
..............................FRRRRrrdRoroobbBBBsoBbbbskoook
.............................rrrRRrroRrrkodbbBbbbBbbbsooooo
............................r..RRrdoRRrk.odbbbbbbbbbbsooook
..............................rRr..kRro..kddssbbbbbsdooook
..............................Rrr..rdd...ksddssssssdooook
..............................rr.........osssoodsdokkokk
..............................r..........dssbskkokkakk
........................................kdsdabkokacao
....................dBbbbd.............dosboaBddnCPk
..................dbbsssss............dosssbBkbcCCCk
.................sbssood.............oddossaaobCCCC
...............ossssdk.............kosYyyGoBasaCCCc
...............ssssdo.............kBoegsggbBobaCCCs
..............osssso..............AAsGGGYGgbobcCCCk
..............dsssd.............ooABbaAaaaskbbCCCC
.............ossssd.............dkoBbGaBBobkbCCCCk
.............osssso............osdBssrkkdaBkbCCCCo
.............dsssso............ddBBBBbbBBBbdBCCCoo
.............dsssso...........osobBBaABBBbrsCCCCoso
.............dssssd...........obboodbsdssBkbCCCaddo
.............dssssd..........kssbsdkoooooodcCCCodso
.............ddsssso.........ksbbbbsdddoddcCCcAddddk
.............kodsssso........kdbbbbbbbbbsdccCnoddddk
.............kodssssdk.....kdkdsbbbbbbbbdBnnnoddddo
..............kodssssssooodddodbbbbbbbssoAnAkoddddo
..............koddsssssssdsddkosbbbsbsbdBAakoddddok
...............kooddsssssdsdookdbsbbbsdkakkooddoo
................kooddsddddddookdssssddkkkoooooook
..................koododdooookkddddook....oooook
.....................kkkkkk...oddook......oooook
.............................kdddo........koooookkk
.............................osbdo..........kooodbsbk
............................kboBob...........kkkkkkkk
.............................dkdko`,
    success: `
.
.
.
........................................kylck..............G
.......................................ogGYhYk
...................................oooknGosgdk
..................................CtlTgoobbbboA.......kCed
.................................kCTbhagBAEeEbBb.....kYggYo
.................................kggggaoEEEeBBskdo...eRCyGG
.................................ogbgsoeeBbbbbcEFR...YgyyGG
...............................kEEkybbECssodbeeEEek..yhyyYG
..............................oECPkGoEEsdkbBEEEeeCk...gykg
..............................EiPBsbkEebosseeBEBeEk....boB
.............................kEPPakAsEBbbbEeeeeEEe....kbaB
.............................kCiPAkBdEECEEEEEEEeCk....ksBd
..............................nECPkgdEEEEEEEEECck.....sddk
..............................oaEekBBCEeeEEeCcAo.....osso
..............................ookdkgoAceCCCcnAd.....osssk
...............................kookbddBPcccccnk.....dssdo
................................kdksdbbbbieeeea....osssd
.................................odddssbbBeeeeeo..ssssso
..................................kooddsbbBeeeearrdssddk
....................................kkossbBaeakkFFkdddo
.....................................oooorFFFFFRRrddddk
.............................rFFRrdrorrRrrFrrrRrrorodo
............................FRRRrrrrrorFFFRFFFFFRrRkok
...........................rrdrrrdRRrRrkkkkkrrFFRFRkk
..............................dFRRRroosbbbsdAABdrRRrd
.............................rRRRrooosbbbbbbBeCcnkrr
............................sRFRd...sbbbbbbdAeeeecbr
............................RRRr...ksbbbbsabBoeeeeno
...........................sRRRo...dsssdoobbdoEeeeCo
.............................Rr...kdsbbBaBbbBdeeeeeo
..............................s...ksbbbbbbbbsaeeeeek
..................................odsbbbbsskkAeeeeck
...................................kddddooodkaeeeCa
...................sddd..............kkkoosbkBCeCCd
................odbBsdood.............kodoaBsbCeCCo
...............obbbsod...............okddBBosCCCCC
..............osBsso...............ksodssaAdbCCCCA
.............ossssd..............kodhhhdoBbbbCCCCo
.............dsssdo.............AsodGRrsBakbbCCCCk
.............dssso.............kaargoyGYgsdbACCCck
............osssdo.............kBBaAbaaabosbCCCCbo
............osssd..............soaEGBBasbkbbCCCCsdk
...........odsssd.............kBBoyykkbBBobcCCCCddk
...........odsssd.............kBBsBoBBabbsbCCCCcddo
...........odsssso............kbBaabBBabksbCCCCbddo
...........kdsssso............okodbssdbbosCCCCCddddk
............odssssk...........koooooookobcCCCCAodddk
............kdssssd..........kodbbsddsbbdCCCCCoddddk
.............ddssssod.......okosbbbbbbbbdCCCCAodddo
.............ooddssssod..oodooksbbbbbbbdAcccnoddddo
..............odddsssssddddddoosbsbsbsdonAAAoodddok
...............ooddsssssddddooksbssbsdkaaakkodddok
................koodddddddddokdssbdddkBakkoooddok
..................koodoodoookoddddookk....kooook
....................kkkkkk..kddddok.......koooook
............................dsboo..........kooooodoBo
...........................dbadAo...........kkoodsbok
...........................kkkkko`,
    error: `
.
.
.
.
.
.
.
.
.
.
.
....................................................ood
..................................................aECcec
.................................................kkYooYoa
.................................................shtkhGsAk
................................................oogsgggdgk
.............................................koddGskkoBeEak
............................................kAkhkssBaEEebddd
...........................................kglTdyoBEeEEbseWdb
...........................................ntTTaGkCEEEEaskkdck
...........................................nnkcGaoeEEEEBbddcEa
...........................................kddgboaeebBbbbEREeEs
..........................................bBosskBEEsdssbnAREEE
.........................................kEeAgbknebkkodbeeeeee
.........................................aEfAdsbEedkWsseeeEbek
.........................................aEPAkgdEbskkodeeeeEk
.........................................bEPAdgdebsssbEEeeek
.........................................ocePngoCebbbEEEECk
...........................................scAbkCeeeeeeCAo
............................................kogoBneCCccAA
.............................................obkdbdBAnncb
.............................................koosdsccccck
.......................................do...dkddsbBCCeeCk
.....................................RFRRRrorrdssbbeeeee
....................................RRRRRrrrdRRksbCeeeec
...................................dRrrrRdRoRrRFdoeeeeCor
....................ddddd..........ro..dRrrorRrRFFdcCcAkRo
.................dsbbbbbbb.........d...rrrddkrFFRRFFRrrRRo
................sbbsssdsssd............rrkkbbkrRRrRRRFRRr
...............sbsssdooodos............dodaBkoorRRRrrrrro
.............odbssso......d...........ooskaBsbsorFFRrrrrr
............ossssdo...............ddossbsaBkbBBbdoRRFFRRRo
............osssdo.............odBBbbssbsBBobBBBbokrFRRRro
...........ossssdk...........oBBBBddehhdoBBsbbBBBboaorRRr
..........oosssdk...........oBBBbybogGrrggssbbbbBbBCAkrro
..........odssso...........obBBbkaoGyGyykgkbbbbbBbBCCAkr
..........ddsssk..........osBBbbkBBGnrAadgosbbbbbsCCCd.o
..........ddssso..........dbBBbssaBaaBBabsodbbbbboCCCk
..........ddsssk.........dsBbbbkBsogHkkbBoosbbbbbonAkk
..........ddsssd........kdbbbbBkBBssoBBabkosbbbbboAkok
..........ddsssso.......osbbbBbkBBbaoBBabkobbbbbsAooo
..........kodsssdo......obbbBbboosbBsbbssoksbbbbooood
..........koddssddo.....dbbbbbbbookkkkkkoAodbbbbkoooo
...........kodsssssok..kssbbbbbbbboookoaaaadsbbbkoooo
............odddsdsdddokossbbbbbbbsdokaAAaBdsbbb.koooo
.............oooddsdddooosbbbbbbssddokaAAbdksssb.koook
..............kodddddoooossbssbssddokaAak..ksssd..oooo
...............koooodoookdsbsookkookaakkkk..dssd..koookk
.................kkkooookkdddoBBaakkkkooook.ossaBk.oobaBk
........................kooddbBaBabkkkkk....kdBaad.ooobko
.........................kkkkkkkkkk..........kkkkk`,
};
