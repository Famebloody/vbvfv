// Справочник команд: положите логотип (svg/png) в logos/teams/ и допишите строку в teams: {id:'…', name:'…', city:'…', src:'logos/teams/…', short?:'ХОК', color?:'#rrggbb'}.
// short/color необязательны: короткое = первые 3 буквы name, цвет = основной цвет логотипа.
window.BANDY_LOGOS = {
  partners: [
    { src: 'logos/partners/primorye.svg', alt: 'Приморский край' },
    { src: 'logos/partners/arsenyev.svg', alt: 'Арсеньев' },
    { src: 'logos/partners/fhmr.png', alt: 'ФХМР' }
  ],
  teams: [
    { id: 'vostok', name: 'Восток', city: 'Арсеньев', color: '#e00029', src: 'logos/teams/vostok.svg' },
    { id: 'kuzbass', name: 'Кузбасс-2', city: 'Кемерово', color: '#ff8a1d', src: 'logos/teams/kuzbass_low.png' },
    { id: 'SKA-neft-2', name: 'СКА-Нефтяник-2', city: 'Хабаровск', src: 'logos/teams/SKA-Neftyanik.svg' },
    { id: 'enisey-2', name: 'Енисей-2', city: 'Красноярск', src: 'logos/teams/hk-enisej.png' },
    { id: 'baykal-sokol-2', name: 'Байкальские Соколы-2', city: 'Иркутск', src: 'logos/teams/baykal-sokol-2.png' },
    { id: 'sayany', name: 'Саяны-2', city: 'Абакан', src: 'logos/teams/sayany.png' },
    { id: 'sibselmash', name: 'Сибсельмаш-2', city: 'Новосибирск', src: 'logos/teams/sibselmash.png' },
    { id: 'zorky', name: 'Зоркий', city: 'Красногорск', src: 'logos/teams/zorky.png' }
  ]
};
