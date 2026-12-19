function getParameterByName(name, url) {
    if (!url) url = window.location.href;
    name = name.replace(/[[\]]/g, '\\$&');
    var regex = new RegExp('[?&]' + name + '(=([^&#]*)|&|#|$)'),
        results = regex.exec(url);
    if (!results) return null;
    if (!results[2]) return '';
    return decodeURIComponent(results[2].replace(/\+/g, ' '));
}

var config = {
  apiKey: "AIzaSyBOPlcqqMo2Sbnofd-7bNexMZkqWVbpy2w",
  authDomain: "vbvfv-score.firebaseapp.com",
  projectId: "vbvfv-score",
  storageBucket: "vbvfv-score.firebasestorage.app",
  messagingSenderId: "289900997295",
  appId: "1:289900997295:web:c72e532fb0ff3f506a025a"
};


var scoreboard_data={};
firebase.initializeApp(config);
db = firebase.firestore();
if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
  db.settings({ host: 'localhost:8080', ssl: false });
}
scoreboard_collection=db.collection('volleyball')
var game_id=getParameterByName('game');
if(!game_id) game_id='test1';
console.log(game_id);
scoreboard_query=scoreboard_collection.doc(game_id)
